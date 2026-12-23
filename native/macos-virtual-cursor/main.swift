import AppKit
import CoreGraphics
import Foundation

func emit(_ object: [String: Any]) {
  guard let data = try? JSONSerialization.data(withJSONObject: object), let text = String(data: data, encoding: .utf8) else {
    return
  }
  FileHandle.standardOutput.write(Data((text + "\n").utf8))
}

private func number(_ args: [String: Any], _ key: String) -> CGFloat? {
  if let value = args[key] as? Double { return CGFloat(value) }
  if let value = args[key] as? Int { return CGFloat(value) }
  if let value = args[key] as? NSNumber { return CGFloat(truncating: value) }
  return nil
}

private func text(_ args: [String: Any], _ key: String) -> String? {
  args[key] as? String
}

final class OverlayController {
  static let shared = OverlayController()

  private enum Visibility {
    case hidden, visible, fading, sleeping, asleep
  }

  private let panelSize = CGSize(width: 132, height: 132)
  private let anchorFraction = CGPoint(x: 0.30, y: 0.26)
  private let fadeInSeconds: TimeInterval = 0.12
  private let fadeOutSeconds: TimeInterval = 0.18
  private let sweepSeconds: TimeInterval = 3.8
  private let rippleSeconds: TimeInterval = 0.5

  private var panel: NSPanel?
  private var view: CursorView?
  private var timer: Timer?
  private var buffer = Data()
  private var visibility: Visibility = .hidden
  private var portal: CursorPortalAnimation?
  private var clickAfterWake: CGPoint?
  private var endAfterWake = false
  private var readyAfterWake: [Int] = []
  private var fade: CGFloat = 0
  private var target: CGPoint?
  private var current: CGPoint?
  private var lastActivityAt: TimeInterval = 0
  private var lastTickAt: TimeInterval = 0
  private var sweepPhase: CGFloat = 0
  private var rippleStarts: [TimeInterval] = []
  private var paused = false
  private lazy var tips = TipsController(send: emit)
  private lazy var status = StatusOverlay()

  func start() {
    let contentRect = NSRect(origin: .zero, size: panelSize)
    let panel = NSPanel(
      contentRect: contentRect,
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
    let view = CursorView(frame: contentRect)
    panel.contentView = view
    self.panel = panel
    self.view = view

    FileHandle.standardInput.readabilityHandler = { [weak self] handle in
      let data = handle.availableData
      if data.isEmpty {
        DispatchQueue.main.async { self?.shutdown(reason: "eof") }
        return
      }
      self?.ingest(data)
    }
  }

  private func ingest(_ data: Data) {
    buffer.append(data)
    while let index = buffer.firstIndex(of: 0x0a) {
      let lineData = buffer.subdata(in: buffer.startIndex..<index)
      buffer.removeSubrange(buffer.startIndex...index)
      guard !lineData.isEmpty else { continue }
      guard
        let object = try? JSONSerialization.jsonObject(with: lineData) as? [String: Any],
        let command = object["cmd"] as? String
      else { continue }
      let args = object["args"] as? [String: Any] ?? [:]
      DispatchQueue.main.async { [weak self] in
        self?.handle(command, args)
      }
    }
  }

  private func handle(_ command: String, _ args: [String: Any]) {
    let now = ProcessInfo.processInfo.systemUptime
    switch command {
    case "begin":
      lastActivityAt = now
      begin(at: now)
    case "prepare":
      guard let id = args["id"] as? Int,
        let x = number(args, "x"), let y = number(args, "y") else { return }
      if visibility == .visible {
        lastActivityAt = now
        begin(at: now)
      } else {
        moveTo(CGPoint(x: x, y: y), at: now)
      }
      if portal != nil {
        readyAfterWake.append(id)
      } else {
        emit(["event": "cursor.ready", "id": id])
      }
    case "move":
      if let x = number(args, "x"), let y = number(args, "y") {
        moveTo(CGPoint(x: x, y: y), at: now)
      }
    case "click":
      if let x = number(args, "x"), let y = number(args, "y") {
        moveTo(CGPoint(x: x, y: y), at: now, snap: true)
      } else if visibility == .visible && portal == nil {
        rippleStarts.append(now)
      }
    case "theme":
      applyTheme(args)
      tips.handle(command, args)
    case "pause":
      paused = true
      status.dim(true)
      begin(at: now)
    case "resume":
      if paused { lastActivityAt = now }
      paused = false
      status.dim(false)
    case "tip.show", "tip.settle", "tip.hide":
      tips.handle(command, args)
    case "status":
      let label = text(args, "text") ?? ""
      let kind = StatusKind(rawValue: text(args, "kind") ?? "spin") ?? .spin
      status.update(text: label, kind: kind, at: current, primaryHeight: primaryScreenHeight())
    case "end":
      paused = false
      end()
    case "quit":
      shutdown(reason: "quit")
    default:
      break
    }
  }

  private func applyTheme(_ args: [String: Any]) {
    let dark = (args["dark"] as? Bool) ?? true
    let fallback = dark ? CursorTheme.dark : CursorTheme.light
    let accent = text(args, "accent") ?? ""
    let onAccent = text(args, "onAccent") ?? ""
    let theme = CursorTheme.make(
      accentHex: accent,
      onAccentHex: onAccent,
      fallbackAccent: fallback.accent
    )
    view?.dark = dark
    view?.theme = theme
    view?.needsDisplay = true
    status.theme(theme, dark: dark)
  }

  private func begin(at now: TimeInterval) {
    endAfterWake = false
    guard visibility != .visible, let panel, let view, let current else { return }
    status.setCursorShown(true, at: current, primaryHeight: primaryScreenHeight())
    switch visibility {
    case .asleep, .sleeping:
      if let animation = portal, !animation.isFinished(at: now) {
        portal = animation.reversed(at: now)
      } else {
        portal = CursorPortalAnimation(track: cursorPortalWake, start: now,
          reducedMotion: NSWorkspace.shared.accessibilityDisplayShouldReduceMotion)
      }
      fade = 1
    case .hidden:
      sweepPhase = 0
      fade = 0
    case .fading, .visible:
      break
    }
    visibility = .visible
    view.portal = portal?.frame(at: now)
    view.alpha = paused ? fade * 0.78 : fade
    view.needsDisplay = true
    place(panel: panel, at: current)
    panel.orderFrontRegardless()
    startTicker(at: now)
  }

  private func moveTo(_ point: CGPoint, at now: TimeInterval, snap: Bool = false) {
    if current == nil || visibility == .asleep {
      current = point
    }
    target = point
    lastActivityAt = now
    begin(at: now)
    if snap {
      if portal != nil {
        clickAfterWake = point
      } else {
        current = point
        rippleStarts.append(now)
      }
    }
  }

  private func end() {
    status.clear()
    guard visibility == .visible else { return }
    if portal != nil {
      endAfterWake = true
    } else {
      visibility = .fading
    }
  }

  private func startTicker(at now: TimeInterval) {
    guard timer == nil else { return }
    lastTickAt = now
    let ticker = Timer(timeInterval: 1.0 / 60.0, repeats: true) { [weak self] _ in
      self?.tick()
    }
    RunLoop.main.add(ticker, forMode: .common)
    timer = ticker
  }

  private func tick() {
    guard let panel, let view, var current, let target else { return }
    let now = ProcessInfo.processInfo.systemUptime
    let dt = min(0.1, now - lastTickAt)
    lastTickAt = now

    if !paused && visibility == .visible && now - lastActivityAt >= cursorIdleHideSeconds {
      visibility = .sleeping
      portal = CursorPortalAnimation(track: cursorPortalSleep, start: now,
        reducedMotion: NSWorkspace.shared.accessibilityDisplayShouldReduceMotion)
    }
    if let animation = portal, animation.isFinished(at: now) {
      portal = nil
      if visibility == .sleeping {
        finish(asleep: true)
        return
      }
      if endAfterWake {
        endAfterWake = false
        end()
      }
    }
    fade = visibility == .fading
      ? max(0, fade - CGFloat(dt / fadeOutSeconds))
      : min(1, fade + CGFloat(dt / fadeInSeconds))
    if fade <= 0 && visibility == .fading {
      finish()
      return
    }

    if portal == nil {
      if let click = clickAfterWake {
        current = click
        clickAfterWake = nil
        rippleStarts.append(now)
      } else {
        let smoothing = 1 - exp(-dt / 0.055)
        current.x += (target.x - current.x) * CGFloat(smoothing)
        current.y += (target.y - current.y) * CGFloat(smoothing)
        if abs(target.x - current.x) < 0.15 { current.x = target.x }
        if abs(target.y - current.y) < 0.15 { current.y = target.y }
      }
    }
    self.current = current

    if paused {
      sweepPhase = 0.6
    } else {
      sweepPhase += CGFloat(dt / sweepSeconds)
      if sweepPhase > 1 { sweepPhase -= floor(sweepPhase) }
    }

    rippleStarts.removeAll { now - $0 > rippleSeconds }
    view.ripples = rippleStarts.map { CGFloat((now - $0) / rippleSeconds) }
    view.sweepPhase = sweepPhase
    view.alpha = paused ? fade * 0.78 : fade
    view.portal = portal?.frame(at: now)
    view.needsDisplay = true

    place(panel: panel, at: current)
    status.follow(at: current, primaryHeight: primaryScreenHeight())
    if portal == nil && !readyAfterWake.isEmpty {
      let ids = readyAfterWake
      readyAfterWake.removeAll()
      for id in ids { emit(["event": "cursor.ready", "id": id]) }
    }
  }

  private func place(panel: NSPanel, at point: CGPoint) {
    let cocoa = cocoaPoint(point)
    let origin = CGPoint(
      x: cocoa.x - panelSize.width * anchorFraction.x,
      y: cocoa.y - (panelSize.height - panelSize.height * anchorFraction.y)
    )
    panel.setFrameOrigin(origin)
  }

  private func cocoaPoint(_ point: CGPoint) -> CGPoint {
    cocoaPointFromCG(point, primaryHeight: primaryScreenHeight())
  }

  private func primaryScreenHeight() -> CGFloat {
    let primary = NSScreen.screens.first { $0.frame.origin == .zero } ?? NSScreen.screens.first
    return primary?.frame.height ?? 0
  }

  private func finish(asleep: Bool = false) {
    if asleep {
      status.setCursorShown(false)
    } else {
      status.clear()
    }
    visibility = asleep ? .asleep : .hidden
    portal = nil
    clickAfterWake = nil
    endAfterWake = false
    readyAfterWake.removeAll()
    fade = 0
    rippleStarts.removeAll()
    view?.portal = nil
    view?.alpha = 0
    panel?.orderOut(nil)
    timer?.invalidate()
    timer = nil
  }

  func shutdown(reason: String) {
    finish()
    status.shutdown()
    tips.shutdown()
    FileHandle.standardInput.readabilityHandler = nil
    emit(["event": "closed", "reason": reason])
    exit(0)
  }
}

if CommandLine.arguments.contains("--selftest") {
  let cases: [(cg: CGPoint, primary: CGFloat, cocoa: CGPoint)] = [
    (CGPoint(x: 900, y: 600), 1117, CGPoint(x: 900, y: 517)),
    (CGPoint(x: 0, y: 0), 1117, CGPoint(x: 0, y: 1117)),
    (CGPoint(x: 1200, y: -300), 1117, CGPoint(x: 1200, y: 1417)),
    (CGPoint(x: -250, y: 300), 900, CGPoint(x: -250, y: 600)),
  ]
  var failures = 0
  for item in cases {
    let got = cocoaPointFromCG(item.cg, primaryHeight: item.primary)
    if abs(got.x - item.cocoa.x) > 0.001 || abs(got.y - item.cocoa.y) > 0.001 {
      failures += 1
      emit([
        "event": "selftest.fail",
        "cg": [item.cg.x, item.cg.y],
        "primary": item.primary,
        "got": [got.x, got.y],
        "want": [item.cocoa.x, item.cocoa.y],
      ])
    }
  }
  let visible = CGRect(x: 0, y: 25, width: 1440, height: 850)
  let card = CGSize(width: 340, height: 180)
  let layouts: [(anchor: CGRect?, want: CGPoint)] = [
    (CGRect(x: 200, y: 300, width: 300, height: 60), CGPoint(x: 518, y: 261.6)),
    (CGRect(x: 1100, y: 300, width: 300, height: 60), CGPoint(x: 742, y: 261.6)),
    (CGRect(x: 100, y: 100, width: 1240, height: 60), CGPoint(x: 550, y: 178)),
    (CGRect(x: 10, y: 0, width: 1420, height: 840), CGPoint(x: 1086, y: 35)),
    (nil, CGPoint(x: 1086, y: 35)),
    (CGRect(x: 1300, y: 760, width: 120, height: 40), CGPoint(x: 942, y: 683)),
  ]
  for item in layouts {
    let got = TipLayout.origin(card: card, anchor: item.anchor, visible: visible)
    if abs(got.x - item.want.x) > 0.01 || abs(got.y - item.want.y) > 0.01 {
      failures += 1
      emit(["event": "selftest.fail", "layout": [got.x, got.y], "want": [item.want.x, item.want.y]])
    }
  }
  let statusVisible = CGRect(x: 0, y: 0, width: 1440, height: 850)
  let statusChip = CGSize(width: 110, height: 30)
  let statusCases: [(pointer: CGPoint, id: String, origin: CGPoint)] = [
    (CGPoint(x: 720, y: 420), "below-right", CGPoint(x: 734, y: 452)),
    (CGPoint(x: 10, y: 10), "below-right", CGPoint(x: 24, y: 42)),
    (CGPoint(x: 1430, y: 10), "below-left", CGPoint(x: 1306, y: 42)),
    (CGPoint(x: 10, y: 840), "above-right", CGPoint(x: 24, y: 798)),
    (CGPoint(x: 1430, y: 840), "above-left", CGPoint(x: 1306, y: 798)),
  ]
  let statusInner = statusVisible.insetBy(dx: StatusLayout.padding, dy: StatusLayout.padding)
  for item in statusCases {
    let got = StatusLayout.frame(chip: statusChip, pointer: item.pointer, visible: statusVisible)
    if got.id != item.id || abs(got.frame.minX - item.origin.x) > 0.01 || abs(got.frame.minY - item.origin.y) > 0.01 {
      failures += 1
      emit(["event": "selftest.fail", "status": [got.frame.minX, got.frame.minY], "want": [item.origin.x, item.origin.y], "anchor": got.id])
    }
    let hotspot = CGRect(x: item.pointer.x - 10, y: item.pointer.y - 4, width: 36, height: 28)
    if !statusInner.contains(got.frame) || StatusLayout.overlap(got.frame, hotspot) > 0.5 {
      failures += 1
      emit(["event": "selftest.fail", "status-box": [got.frame.minX, got.frame.minY, got.frame.width, got.frame.height]])
    }
  }
  let screens = NSScreen.screens.map { screen -> [String: Any] in
    [
      "origin": [screen.frame.origin.x, screen.frame.origin.y],
      "height": screen.frame.height,
      "scale": screen.backingScaleFactor,
    ]
  }
  emit(["event": "selftest", "cases": cases.count + layouts.count + statusCases.count, "failures": failures, "screens": screens])
  exit(failures == 0 ? 0 : 1)
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
OverlayController.shared.start()
emit(["event": "ready", "version": "1"])
app.run()
