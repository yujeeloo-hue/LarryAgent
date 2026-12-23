import AppKit
import CoreGraphics

enum StatusKind: String {
  case spin
  case wait
  case done
}

struct StatusCandidate {
  let id: String
  let bias: CGFloat
  let x: (CGPoint, CGSize) -> CGFloat
  let y: (CGPoint, CGSize) -> CGFloat
}

enum StatusLayout {
  static let padding: CGFloat = 10
  static let freeShift: CGFloat = 8
  static let guardBox = CGRect(x: -10, y: -4, width: 36, height: 28)

  static let candidates: [StatusCandidate] = [
    StatusCandidate(id: "below-right", bias: 0,
      x: { p, _ in p.x + 14 }, y: { p, h in p.y + 32 }),
    StatusCandidate(id: "below-left", bias: 200,
      x: { p, w in p.x - 14 - w.width }, y: { p, h in p.y + 32 }),
    StatusCandidate(id: "above-right", bias: 420,
      x: { p, _ in p.x + 14 }, y: { p, h in p.y - 12 - h.height }),
    StatusCandidate(id: "above-left", bias: 620,
      x: { p, w in p.x - 14 - w.width }, y: { p, h in p.y - 12 - h.height }),
    StatusCandidate(id: "right", bias: 860,
      x: { p, _ in p.x + 34 }, y: { p, h in p.y - h.height / 2 }),
    StatusCandidate(id: "left", bias: 940,
      x: { p, w in p.x - 20 - w.width }, y: { p, h in p.y - h.height / 2 }),
    StatusCandidate(id: "right-far", bias: 1040,
      x: { p, _ in p.x + 96 }, y: { p, h in p.y - h.height / 2 }),
    StatusCandidate(id: "left-far", bias: 1120,
      x: { p, w in p.x - 96 - w.width }, y: { p, h in p.y - h.height / 2 }),
  ]

  static func overlap(_ a: CGRect, _ b: CGRect) -> CGFloat {
    let rect = a.intersection(b)
    return rect.isNull || rect.isEmpty ? 0 : rect.width * rect.height
  }

  static func frame(chip: CGSize, pointer: CGPoint, visible: CGRect) -> (frame: CGRect, id: String) {
    let minX = visible.minX + padding
    let minY = visible.minY + padding
    let maxX = max(minX, visible.maxX - chip.width - padding)
    let maxY = max(minY, visible.maxY - chip.height - padding)
    let guardRect = CGRect(x: pointer.x + guardBox.minX, y: pointer.y + guardBox.minY,
      width: guardBox.width, height: guardBox.height)
    var best: (score: CGFloat, frame: CGRect, id: String)?
    for candidate in candidates {
      let ideal = CGPoint(x: candidate.x(pointer, chip), y: candidate.y(pointer, chip))
      let clamped = CGPoint(x: min(max(ideal.x, minX), maxX), y: min(max(ideal.y, minY), maxY))
      let rect = CGRect(origin: clamped, size: chip)
      let shift = abs(clamped.x - ideal.x) + abs(clamped.y - ideal.y)
      let penalty = max(0, shift - freeShift) * 40
      let score = overlap(rect, guardRect) * 30 + penalty + candidate.bias
      if best == nil || score < best!.score {
        best = (score, rect, candidate.id)
      }
    }
    return (best!.frame, best!.id)
  }
}

private final class StatusGlyphView: NSView {
  var kind: StatusKind = .spin
  var phase: CGFloat = 0
  var accent: NSColor = .white
  var success: NSColor = .green
  var track: NSColor = .gray

  override var isFlipped: Bool { true }
  override var isOpaque: Bool { false }

  override func draw(_ dirtyRect: NSRect) {
    guard let ctx = NSGraphicsContext.current?.cgContext else { return }
    let center = CGPoint(x: bounds.midX, y: bounds.midY)
    switch kind {
    case .spin:
      let radius = min(bounds.width, bounds.height) / 2 - 0.75
      ctx.setStrokeColor(track.cgColor)
      ctx.setLineWidth(1.5)
      ctx.addEllipse(in: CGRect(x: center.x - radius, y: center.y - radius,
        width: radius * 2, height: radius * 2))
      ctx.strokePath()

      ctx.setStrokeColor(accent.cgColor)
      ctx.setLineWidth(1.5)
      ctx.setLineCap(.butt)
      let start = -CGFloat.pi / 2 + phase * 2 * .pi
      ctx.addArc(center: center, radius: radius, startAngle: start,
        endAngle: start + CGFloat.pi / 2, clockwise: false)
      ctx.strokePath()
    case .wait:
      let scale = min(bounds.width, bounds.height) / 24
      ctx.setStrokeColor(accent.cgColor)
      ctx.setLineWidth(2.6 * scale)
      ctx.setLineCap(.round)
      ctx.setLineJoin(.round)
      let radius = 10 * scale
      ctx.addEllipse(in: CGRect(x: center.x - radius, y: center.y - radius,
        width: radius * 2, height: radius * 2))
      ctx.strokePath()
      ctx.move(to: CGPoint(x: center.x, y: center.y + (6 - 12) * scale))
      ctx.addLine(to: CGPoint(x: center.x, y: center.y))
      ctx.addLine(to: CGPoint(x: center.x + (16 - 12) * scale, y: center.y + (14 - 12) * scale))
      ctx.strokePath()
    case .done:
      let scale = min(bounds.width, bounds.height) / 24
      ctx.setStrokeColor(success.cgColor)
      ctx.setLineWidth(2.6 * scale)
      ctx.setLineCap(.round)
      ctx.setLineJoin(.round)
      ctx.move(to: CGPoint(x: center.x + (20 - 12) * scale, y: center.y + (6 - 12) * scale))
      ctx.addLine(to: CGPoint(x: center.x + (9 - 12) * scale, y: center.y + (17 - 12) * scale))
      ctx.addLine(to: CGPoint(x: center.x + (5 - 12) * scale, y: center.y + (12 - 12) * scale))
      ctx.strokePath()
    }
  }
}

final class StatusChipView: NSView {
  static let font = NSFont.systemFont(ofSize: 12, weight: .medium)
  static let height: CGFloat = 30
  static let leading: CGFloat = 9
  static let trailing: CGFloat = 11
  static let glyphSize: CGFloat = 12
  static let gap: CGFloat = 8
  static let radius: CGFloat = 9
  static let maxTextWidth: CGFloat = 300

  private let effect = NSVisualEffectView()
  private let tint = NSView()
  private let border = NSView()
  private let glyph = StatusGlyphView()
  private let label = NSTextField(labelWithString: "")

  var theme = CursorTheme.dark {
    didSet { applyTheme() }
  }
  var text: String = "" {
    didSet { refreshLabel() }
  }
  var kind: StatusKind = .spin {
    didSet {
      glyph.kind = kind
      glyph.needsDisplay = true
    }
  }
  var phase: CGFloat = 0 {
    didSet {
      glyph.phase = phase
      glyph.needsDisplay = true
    }
  }
  var dimmed = false {
    didSet { alphaValue = dimmed ? 0.78 : 1 }
  }

  override init(frame: NSRect) {
    super.init(frame: frame)
    wantsLayer = true
    layer?.masksToBounds = false

    effect.material = .hudWindow
    effect.appearance = NSAppearance(named: .darkAqua)
    effect.blendingMode = .behindWindow
    effect.state = .active
    effect.wantsLayer = true
    effect.layer?.cornerRadius = StatusChipView.radius
    effect.layer?.masksToBounds = true
    addSubview(effect)

    tint.wantsLayer = true
    tint.layer?.cornerRadius = StatusChipView.radius
    tint.layer?.backgroundColor = NSColor(srgbRed: 20 / 255, green: 24 / 255,
      blue: 30 / 255, alpha: 0.68).cgColor
    addSubview(tint)

    border.wantsLayer = true
    border.layer?.cornerRadius = StatusChipView.radius
    border.layer?.borderWidth = 1
    border.layer?.backgroundColor = NSColor.clear.cgColor
    border.layer?.borderColor = NSColor(white: 1, alpha: 0.14).cgColor
    addSubview(border)

    addSubview(glyph)

    label.font = StatusChipView.font
    label.lineBreakMode = .byClipping
    label.maximumNumberOfLines = 1
    label.isBezeled = false
    label.isEditable = false
    label.isSelectable = false
    label.drawsBackground = false
    addSubview(label)

    applyTheme()
  }

  required init?(coder: NSCoder) { nil }

  override var isFlipped: Bool { true }

  private static func attributes(color: NSColor) -> [NSAttributedString.Key: Any] {
    [.font: font, .foregroundColor: color, .kern: 0.1]
  }

  static func measure(_ text: String) -> CGSize {
    let probe = NSTextField(labelWithString: "")
    probe.font = font
    probe.attributedStringValue = NSAttributedString(string: text, attributes: attributes(color: .white))
    let natural = ceil(probe.sizeThatFits(NSSize(width: 10_000, height: 100)).width)
    let width = min(natural, maxTextWidth) + 2
    return CGSize(
      width: leading + glyphSize + gap + width + trailing,
      height: height
    )
  }

  override func layout() {
    super.layout()
    effect.frame = bounds
    tint.frame = bounds
    border.frame = bounds
    glyph.frame = CGRect(x: StatusChipView.leading,
      y: (bounds.height - StatusChipView.glyphSize) / 2,
      width: StatusChipView.glyphSize, height: StatusChipView.glyphSize)
    let textX = StatusChipView.leading + StatusChipView.glyphSize + StatusChipView.gap
    let textHeight = min(bounds.height, ceil(label.intrinsicContentSize.height))
    label.frame = CGRect(x: textX, y: (bounds.height - textHeight) / 2,
      width: max(0, bounds.width - textX - StatusChipView.trailing), height: textHeight)
  }

  private func refreshLabel() {
    label.attributedStringValue = NSAttributedString(string: text,
      attributes: StatusChipView.attributes(color: NSColor(srgbRed: 0.91, green: 0.91, blue: 0.91, alpha: 1)))
    needsLayout = true
  }

  private func applyTheme() {
    glyph.accent = theme.accent
    glyph.track = NSColor(white: 1, alpha: 0.18)
    glyph.success = NSColor(srgbRed: 63 / 255, green: 185 / 255, blue: 80 / 255, alpha: 1)
    refreshLabel()
    needsLayout = true
    needsDisplay = true
    glyph.needsDisplay = true
  }
}

final class StatusOverlay {
  private let margin: CGFloat = 36
  private var panel: NSPanel?
  private var chip: StatusChipView?
  private var text: String?
  private var kind: StatusKind = .spin
  private var phase: CGFloat = 0
  private var targetWidth: CGFloat = 0
  private var width: CGFloat = 0
  private var visible = false
  private var cursorShown = true
  private var dimmed = false
  private var lastPoint: CGPoint?
  private var lastPrimaryHeight: CGFloat = 0
  private var themeValue = CursorTheme.dark
  private var timer: Timer?
  private var lastTickAt: TimeInterval = 0

  func update(text raw: String, kind next: StatusKind, at point: CGPoint?, primaryHeight: CGFloat) {
    let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty else {
      clear()
      return
    }
    lastPoint = point
    lastPrimaryHeight = primaryHeight
    let changed = text != self.text || next != kind
    self.text = text
    kind = next
    guard let chip = ensureChip() else { return }
    chip.text = text
    chip.kind = next
    if changed {
      targetWidth = StatusChipView.measure(text).width
      if !visible {
        width = targetWidth
      }
      applySize()
    }
    if cursorShown {
      presentIfNeeded()
    }
    place()
  }

  func follow(at point: CGPoint?, primaryHeight: CGFloat) {
    if let point {
      lastPoint = point
      lastPrimaryHeight = primaryHeight
    }
    if cursorShown {
      presentIfNeeded()
    }
    place()
  }

  func setCursorShown(_ shown: Bool, at point: CGPoint? = nil, primaryHeight: CGFloat? = nil) {
    if let point {
      lastPoint = point
      if let primaryHeight {
        lastPrimaryHeight = primaryHeight
      }
    }
    cursorShown = shown
    if shown {
      presentIfNeeded()
      place()
    } else {
      dismiss()
    }
  }

  private func presentIfNeeded() {
    guard cursorShown, text != nil, lastPoint != nil, !visible, let panel, chip != nil else { return }
    visible = true
    panel.alphaValue = 0
    panel.orderFrontRegardless()
    NSAnimationContext.runAnimationGroup { context in
      context.duration = 0.16
      panel.animator().alphaValue = 1
    }
    startTimer()
  }

  private func startTimer() {
    guard timer == nil else { return }
    lastTickAt = ProcessInfo.processInfo.systemUptime
    let ticker = Timer(timeInterval: 1.0 / 30.0, repeats: true) { [weak self] _ in
      self?.step()
    }
    RunLoop.main.add(ticker, forMode: .common)
    timer = ticker
  }

  private func stopTimer() {
    timer?.invalidate()
    timer = nil
  }

  private func step() {
    guard visible, let chip else { return }
    let now = ProcessInfo.processInfo.systemUptime
    let dt = min(0.1, now - lastTickAt)
    lastTickAt = now
    phase += CGFloat(dt) / 0.7
    if phase > 1 { phase -= floor(phase) }
    chip.phase = phase
    animateWidth(dt: CGFloat(dt))
    place()
  }

  private func animateWidth(dt: CGFloat) {
    guard abs(width - targetWidth) > 0.25 else {
      if width != targetWidth {
        width = targetWidth
        applySize()
      }
      return
    }
    let k = CGFloat(1 - exp(-Double(dt) / 0.06))
    width += (targetWidth - width) * k
    applySize()
  }

  func theme(_ theme: CursorTheme, dark: Bool) {
    themeValue = dark ? theme : CursorTheme.dark
    chip?.theme = themeValue
  }

  func dim(_ value: Bool) {
    dimmed = value
    chip?.dimmed = value
  }

  func dismiss() {
    stopTimer()
    guard visible else { return }
    visible = false
    NSAnimationContext.runAnimationGroup { context in
      context.duration = 0.16
      panel?.animator().alphaValue = 0
    } completionHandler: { [weak self] in
      guard let self, !self.visible else { return }
      self.panel?.orderOut(nil)
    }
  }

  func clear() {
    text = nil
    dismiss()
  }

  func shutdown() {
    text = nil
    dismiss()
    panel?.orderOut(nil)
    panel = nil
    chip = nil
  }

  private func ensureChip() -> StatusChipView? {
    if let chip { return chip }
    let panel = NSPanel(
      contentRect: NSRect(x: 0, y: 0, width: 160, height: 100),
      styleMask: [.borderless, .nonactivatingPanel],
      backing: .buffered,
      defer: false
    )
    panel.isOpaque = false
    panel.backgroundColor = .clear
    panel.hasShadow = false
    panel.level = .screenSaver
    panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
    panel.ignoresMouseEvents = true
    panel.hidesOnDeactivate = false
    panel.isReleasedWhenClosed = false
    panel.animationBehavior = .none
    panel.sharingType = .none
    panel.alphaValue = 0
    let chip = StatusChipView(frame: .zero)
    chip.theme = themeValue
    let container = NSView(frame: NSRect(x: 0, y: 0, width: 160, height: 100))
    container.addSubview(chip)
    panel.contentView = container
    self.panel = panel
    self.chip = chip
    return chip
  }

  private func applySize() {
    guard let chip, let panel else { return }
    chip.frame = CGRect(x: margin, y: margin, width: width, height: StatusChipView.height)
    panel.setContentSize(CGSize(width: width + margin * 2,
      height: StatusChipView.height + margin * 2))
    place()
  }

  private func place() {
    guard let panel, let chip else { return }
    let size = chip.frame.size
    guard let point = lastPoint else { return }
    let visible = visibleCG(around: point, primaryHeight: lastPrimaryHeight)
    let result = StatusLayout.frame(chip: size, pointer: point, visible: visible)
    let cocoaY = lastPrimaryHeight - (result.frame.minY + size.height)
    let origin = CGPoint(x: result.frame.minX - margin, y: cocoaY - margin)
    panel.setFrameOrigin(origin)
  }

  private func visibleCG(around point: CGPoint, primaryHeight: CGFloat) -> CGRect {
    let cocoa = cocoaPointFromCG(point, primaryHeight: primaryHeight)
    let screen = NSScreen.screens.first { $0.frame.contains(cocoa) }
      ?? NSScreen.main
      ?? NSScreen.screens.first
    guard let visible = screen?.visibleFrame else {
      return CGRect(x: point.x - 400, y: point.y - 400, width: 800, height: 800)
    }
    return CGRect(x: visible.minX, y: primaryHeight - visible.maxY,
      width: visible.width, height: visible.height)
  }
}
