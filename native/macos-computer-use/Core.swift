import AppKit
import ApplicationServices
import CoreGraphics
import CoreImage
import CoreMedia
import CoreVideo
import Foundation
import ImageIO
import ScreenCaptureKit
import Security
import UniformTypeIdentifiers
import Vision

private let helperVersion = "2"
private let maxDepthDefault = 15
private let maxNodesDefault = 8000

private typealias Args = [String: Any]
private typealias Object = [String: Any]

private struct HelperError: Error {
    let code: String
    let message: String
}

private func fail(_ code: String, _ message: String) -> HelperError {
    HelperError(code: code, message: message)
}

private let ownPid = Int(getpid())

private func rejectOwnApp(_ pid: Int, _ surface: String) throws {
    guard pid == ownPid else { return }
    throw fail(
        "self_target",
        "Refusing to read JellyBot's own accessibility tree from \(surface): the in-process AX request re-enters Electron off the main thread and traps the app. Target the other app instead, or use computer_screen for our own window."
    )
}

private let outputLock = NSLock()

private func encodeObject(_ object: Object) -> String {
    if JSONSerialization.isValidJSONObject(object),
       let encoded = try? JSONSerialization.data(withJSONObject: object, options: []) {
        return String(decoding: encoded, as: UTF8.self)
    }
    return "{\"ok\":false,\"code\":\"native_error\",\"error\":\"Could not encode helper response.\"}"
}

private func emit(_ object: Object) {
    let data = Data(encodeObject(object).utf8)
    outputLock.lock()
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data("\n".utf8))
    outputLock.unlock()
}

private func num(_ a: Args, _ key: String) -> Double? {
    (a[key] as? NSNumber)?.doubleValue
}

private func str(_ a: Args, _ key: String) -> String? {
    a[key] as? String
}

private func flag(_ a: Args, _ key: String, _ fallback: Bool) -> Bool {
    (a[key] as? NSNumber)?.boolValue ?? fallback
}

private func r1(_ value: Double) -> Double {
    (value * 10).rounded() / 10
}

private func pointObject(_ p: CGPoint) -> Object {
    ["x": r1(Double(p.x)), "y": r1(Double(p.y))]
}

private func rectObject(_ r: CGRect) -> Object {
    ["x": r1(Double(r.origin.x)), "y": r1(Double(r.origin.y)), "width": r1(Double(r.width)), "height": r1(Double(r.height))]
}

private func nullable(_ value: Any?) -> Any {
    value ?? NSNull()
}

private func screens() -> [Object] {
    var count: UInt32 = 0
    guard CGGetActiveDisplayList(0, nil, &count) == .success, count > 0 else { return [] }
    var ids = [CGDirectDisplayID](repeating: 0, count: Int(count))
    guard CGGetActiveDisplayList(count, &ids, &count) == .success else { return [] }
    let main = CGMainDisplayID()
    return ids.prefix(Int(count)).map { id in
        let bounds = CGDisplayBounds(id)
        var scale = 1.0
        if let mode = CGDisplayCopyDisplayMode(id), bounds.width > 0, mode.pixelWidth > 0 {
            scale = Double(mode.pixelWidth) / Double(bounds.width)
        }
        var screen = rectObject(bounds)
        screen["id"] = Int(id)
        screen["is_main"] = id == main
        screen["scale"] = (scale * 1000).rounded() / 1000
        screen["pixels_wide"] = Int((Double(bounds.width) * scale).rounded())
        screen["pixels_high"] = Int((Double(bounds.height) * scale).rounded())
        return screen
    }
}

private func permissions(prompt: Bool) -> Object {
    let accessibility = prompt
        ? AXIsProcessTrustedWithOptions(["AXTrustedCheckOptionPrompt": true] as CFDictionary)
        : AXIsProcessTrusted()
    var capture = CGPreflightScreenCaptureAccess()
    if prompt && !capture { capture = CGRequestScreenCaptureAccess() }
    var hints: [String] = []
    if !accessibility {
        hints.append("Accessibility is off: System Settings → Privacy & Security → Accessibility, enable Larry Agent (or the terminal running it in development), then restart it.")
    }
    if !capture {
        hints.append("Screen Recording is off (needed for screenshots and OCR): System Settings → Privacy & Security → Screen & System Audio Recording, enable Larry Agent, then retry.")
    }
    return ["accessibility": accessibility, "screen_capture": capture, "hints": hints]
}

private func cgWindows() -> [[String: Any]] {
    (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]) ?? []
}

private func windowPid(_ w: [String: Any]) -> Int? { w[kCGWindowOwnerPID as String] as? Int }
private func windowLayer(_ w: [String: Any]) -> Int { w[kCGWindowLayer as String] as? Int ?? 0 }
private func windowOwner(_ w: [String: Any]) -> String { w[kCGWindowOwnerName as String] as? String ?? "" }

private func windowBounds(_ w: [String: Any]) -> CGRect {
    let b = w[kCGWindowBounds as String] as? [String: Any] ?? [:]
    return CGRect(
        x: b["X"] as? Double ?? 0,
        y: b["Y"] as? Double ?? 0,
        width: b["Width"] as? Double ?? 0,
        height: b["Height"] as? Double ?? 0
    )
}

private func frontmostPid() -> Int? {
    if let app = NSWorkspace.shared.frontmostApplication { return Int(app.processIdentifier) }
    return cgWindows().first(where: { windowLayer($0) == 0 && windowPid($0) != nil }).flatMap(windowPid)
}

private func systemInfo() -> Object {
    [
        "version": helperVersion,
        "platform": "macos",
        "screens": screens(),
        "permissions": permissions(prompt: false),
        "frontmost_pid": nullable(frontmostPid()),
        "background_input": setWindowLocation != nil,
    ]
}

private var heldButtons: [String] = []
private var heldEventNumbers: [String: Int64] = [:]
private var nextMouseEventNumber: Int64 = 1
private let borrowMoveSettleUs: useconds_t = 20_000
private let borrowUpSettleUs: useconds_t = 40_000
private let borrowScrollSettleUs: useconds_t = 30_000

private func allocateMouseEventNumber() -> Int64 {
    let current = nextMouseEventNumber
    nextMouseEventNumber &+= 1
    if nextMouseEventNumber <= 0 { nextMouseEventNumber = 1 }
    return current
}

private struct ButtonEvents {
    let down: CGEventType
    let up: CGEventType
    let drag: CGEventType
    let button: CGMouseButton
}

private func buttonEvents(_ name: String) -> ButtonEvents {
    switch name {
    case "right": return ButtonEvents(down: .rightMouseDown, up: .rightMouseUp, drag: .rightMouseDragged, button: .right)
    case "middle": return ButtonEvents(down: .otherMouseDown, up: .otherMouseUp, drag: .otherMouseDragged, button: .center)
    default: return ButtonEvents(down: .leftMouseDown, up: .leftMouseUp, drag: .leftMouseDragged, button: .left)
    }
}

private func eventFlags(_ names: Any?) -> CGEventFlags {
    var flags: CGEventFlags = []
    for name in (names as? [String]) ?? [] {
        switch name {
        case "cmd": flags.insert(.maskCommand)
        case "shift": flags.insert(.maskShift)
        case "option": flags.insert(.maskAlternate)
        case "control": flags.insert(.maskControl)
        case "fn": flags.insert(.maskSecondaryFn)
        default: break
        }
    }
    return flags
}

private func cursor() -> CGPoint {
    CGEvent(source: nil)?.location ?? .zero
}

private var lastSyntheticPointerAt: Date?

private func markSyntheticPointer() {
    lastSyntheticPointerAt = Date()
}

private func postMouse(
    _ type: CGEventType,
    _ point: CGPoint,
    _ button: CGMouseButton,
    clickState: Int64,
    flags: CGEventFlags,
    eventNumber: Int64 = 0
) {
    guard let event = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: point, mouseButton: button) else { return }
    event.setIntegerValueField(.mouseEventClickState, value: clickState)
    if eventNumber != 0 {
        event.setIntegerValueField(.mouseEventNumber, value: eventNumber)
    }
    event.flags = flags
    markSyntheticPointer()
    event.post(tap: .cghidEventTap)
}

private func inputActivity() -> Object {
    let types: [CGEventType] = [.mouseMoved, .leftMouseDown, .rightMouseDown, .otherMouseDown, .leftMouseDragged, .rightMouseDragged, .scrollWheel]
    let idle = types
        .map { CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: $0) }
        .min() ?? Double.greatestFiniteMagnitude
    var result: Object = ["pointer_idle_s": idle.isFinite ? idle : 1e9, "cursor": pointObject(cursor())]
    if let at = lastSyntheticPointerAt { result["synthetic_age_s"] = Date().timeIntervalSince(at) }
    return result
}

private typealias SetWindowLocation = @convention(c) (CGEvent, CGPoint) -> Void

private let setWindowLocation: SetWindowLocation? = {
    guard let handle = dlopen("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics", RTLD_LAZY),
          let symbol = dlsym(handle, "CGEventSetWindowLocation")
    else { return nil }
    return unsafeBitCast(symbol, to: SetWindowLocation.self)
}()

private let windowNumberField = CGEventField(rawValue: 51)!

private let systemSurfaceOwners: Set<String> = [
    "Window Server",
    "Dock",
    "Control Center",
    "SystemUIServer",
    "Notification Center",
    "NotificationCenter",
    "Spotlight",
    "WindowManager",
]

private struct WindowTarget {
    let pid: Int
    let window: CGWindowID
    let bounds: CGRect
    let layer: Int
    let owner: String

    var systemSurface: Bool { systemSurfaceOwners.contains(owner) }
    var appWindow: Bool { !systemSurface && pid != ownPid }
}

private func windowTarget(at point: CGPoint) -> WindowTarget? {
    let overlayLevel = Int(CGWindowLevelForKey(.screenSaverWindow))
    let windows = (CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]]) ?? []
    for window in windows {
        let layer = windowLayer(window)
        guard layer >= 0, layer < overlayLevel else { continue }
        guard (window[kCGWindowAlpha as String] as? Double ?? 1) > 0.01 else { continue }
        let bounds = windowBounds(window)
        guard bounds.contains(point), let pid = windowPid(window) else { continue }
        let number = window[kCGWindowNumber as String] as? Int ?? 0
        let target = WindowTarget(pid: pid, window: CGWindowID(max(0, number)), bounds: bounds, layer: layer, owner: windowOwner(window))
        if target.systemSurface, coversDisplay(bounds, at: point), !surfaceClaims(point, pid: pid) { continue }
        return target
    }
    return nil
}

private func coversDisplay(_ bounds: CGRect, at point: CGPoint) -> Bool {
    var display: CGDirectDisplayID = 0
    var count: UInt32 = 0
    guard CGGetDisplaysWithPoint(point, 1, &display, &count) == .success, count > 0 else { return false }
    return bounds.insetBy(dx: -1, dy: -1).contains(CGDisplayBounds(display))
}

private func surfaceClaims(_ point: CGPoint, pid: Int) -> Bool {
    guard pid != ownPid else { return false }
    let app = AXUIElementCreateApplication(pid_t(pid))
    AXUIElementSetMessagingTimeout(app, 0.5)
    var found: AXUIElement?
    return AXUIElementCopyElementAtPosition(app, Float(point.x), Float(point.y), &found) == .success && found != nil
}

private func deliverable(_ target: WindowTarget?) -> WindowTarget? {
    guard let target, target.appWindow, setWindowLocation != nil else { return nil }
    return target
}

/// Menus (layer != 0) track the hardware pointer, so a posted click inside one only dismisses it.
private func backgroundTarget(at point: CGPoint) -> WindowTarget? {
    guard let hit = windowTarget(at: point), hit.layer == 0 else { return nil }
    return deliverable(hit)
}

private func backgroundDelivery(_ target: WindowTarget, activated: Bool? = nil) -> Object {
    var delivery: Object = ["mode": "background", "pid": target.pid, "window": Int(target.window), "app": target.owner]
    if let activated { delivery["activated"] = activated }
    return delivery
}

private func route(_ event: CGEvent, at point: CGPoint, to target: WindowTarget) {
    let window = Int64(target.window)
    event.setIntegerValueField(windowNumberField, value: window)
    event.setIntegerValueField(.mouseEventWindowUnderMousePointer, value: window)
    event.setIntegerValueField(.mouseEventWindowUnderMousePointerThatCanHandleThisEvent, value: window)
    setWindowLocation?(event, CGPoint(x: point.x - target.bounds.minX, y: point.y - target.bounds.minY))
    event.postToPid(pid_t(target.pid))
}

private func deliverMouse(
    _ type: CGEventType,
    _ point: CGPoint,
    to target: WindowTarget,
    button: CGMouseButton,
    clickState: Int64,
    flags: CGEventFlags,
    eventNumber: Int64 = 0
) {
    guard let event = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: point, mouseButton: button) else { return }
    event.setIntegerValueField(.mouseEventClickState, value: clickState)
    if eventNumber != 0 {
        event.setIntegerValueField(.mouseEventNumber, value: eventNumber)
    }
    event.flags = flags
    route(event, at: point, to: target)
}

private func matchingAXWindow(_ app: AXUIElement, _ bounds: CGRect) -> AXUIElement? {
    let windows = (axAttribute(app, "AXWindows") as? [AXUIElement]) ?? []
    return windows.first { window in
        guard let frame = axFrame(window) else { return false }
        return abs(frame.minX - bounds.minX) < 2 && abs(frame.minY - bounds.minY) < 2
            && abs(frame.width - bounds.width) < 2 && abs(frame.height - bounds.height) < 2
    }
}

private func focusForClick(_ target: WindowTarget) -> Bool {
    guard target.layer == 0 else { return false }
    let app = applicationElement(target.pid)
    var changed = false
    if (axAttribute(app, "AXFrontmost") as? Bool) != true {
        changed = AXUIElementSetAttributeValue(app, "AXFrontmost" as CFString, kCFBooleanTrue) == .success
    }
    if let window = matchingAXWindow(app, target.bounds), (axAttribute(window, "AXMain") as? Bool) != true {
        AXUIElementPerformAction(window, "AXRaise" as CFString)
        AXUIElementSetAttributeValue(window, "AXMain" as CFString, kCFBooleanTrue)
        changed = true
    }
    guard changed else { return false }
    for _ in 0..<12 {
        if (axAttribute(app, "AXFrontmost") as? Bool) == true { break }
        usleep(25_000)
    }
    usleep(80_000)
    return true
}

private func wantsBorrow(_ a: Args) -> Bool {
    str(a, "delivery") == "borrow"
}

private var borrowedCursor: CGPoint?
private var borrowedPoint: CGPoint?
private var borrowingPointer = false
private var decoupledPointer = false

private func beginPointerBorrow(decouple: Bool = true) {
    guard !borrowingPointer else { return }
    markSyntheticPointer()
    borrowedCursor = cursor()
    CGDisplayHideCursor(CGMainDisplayID())
    if decouple {
        CGAssociateMouseAndMouseCursorPosition(0)
        decoupledPointer = true
    }
    borrowingPointer = true
}

@discardableResult
private func endPointerBorrow(from point: CGPoint) -> Bool {
    guard borrowingPointer else { return false }
    markSyntheticPointer()
    let now = cursor()
    var restored = false
    if let saved = borrowedCursor {
        if hypot(now.x - point.x, now.y - point.y) < 2.0 {
            CGWarpMouseCursorPosition(saved)
            markSyntheticPointer()
            let after = cursor()
            restored = hypot(after.x - saved.x, after.y - saved.y) < 2.0
        }
    }
    if decoupledPointer {
        CGAssociateMouseAndMouseCursorPosition(1)
        decoupledPointer = false
    }
    CGDisplayShowCursor(CGMainDisplayID())
    borrowedCursor = nil
    borrowedPoint = nil
    borrowingPointer = false
    return restored
}

private func borrowedDelivery(_ restored: Bool, target: WindowTarget? = nil, activated: Bool? = nil) -> Object {
    var delivery: Object = ["mode": "borrowed", "cursor_restored": restored]
    if let target {
        delivery["pid"] = target.pid
        delivery["window"] = Int(target.window)
        delivery["app"] = target.owner
    }
    if let activated { delivery["activated"] = activated }
    return delivery
}

private func hoverAlong(points: [CGPoint], intervalMs: Int) -> WindowTarget? {
    var last: WindowTarget?
    for (index, point) in points.enumerated() {
        if borrowingPointer, let held = heldButtons.last {
            let events = buttonEvents(held)
            let eventNumber = heldEventNumbers[held] ?? 0
            CGWarpMouseCursorPosition(point)
            postMouse(events.drag, point, events.button, clickState: 1, flags: [], eventNumber: eventNumber)
            borrowedPoint = point
            last = windowTarget(at: point)
        } else {
            if last.map({ !$0.bounds.contains(point) }) ?? true {
                last = backgroundTarget(at: point)
            }
            if let target = last {
                deliverMouse(.mouseMoved, point, to: target, button: .left, clickState: 0, flags: [])
            }
        }
        if index < points.count - 1 && intervalMs > 0 {
            usleep(useconds_t(intervalMs * 1000))
        }
    }
    return last
}

private func axActions(_ element: AXUIElement) -> [String] {
    var names: CFArray?
    guard AXUIElementCopyActionNames(element, &names) == .success else { return [] }
    return (names as? [String]) ?? []
}

private func axParent(_ element: AXUIElement) -> AXUIElement? {
    guard let parent = axAttribute(element, "AXParent"), CFGetTypeID(parent) == AXUIElementGetTypeID() else { return nil }
    return (parent as! AXUIElement)
}

private func axNumber(_ element: AXUIElement, _ name: String) -> Double? {
    (axAttribute(element, name) as? NSNumber)?.doubleValue
}

private func elementAt(_ point: CGPoint, ownedBy pid: Int) -> AXUIElement? {
    let system = AXUIElementCreateSystemWide()
    AXUIElementSetMessagingTimeout(system, 1.0)
    var found: AXUIElement?
    guard AXUIElementCopyElementAtPosition(system, Float(point.x), Float(point.y), &found) == .success, let element = found else {
        return nil
    }
    var owner: pid_t = 0
    guard AXUIElementGetPid(element, &owner) == .success, Int(owner) == pid else { return nil }
    AXUIElementSetMessagingTimeout(element, 1.0)
    return element
}

private func pressSurface(
    at point: CGPoint,
    target: WindowTarget,
    button: String
) -> Object? {
    let action: String
    switch button {
    case "left": action = "AXPress"
    case "right": action = "AXShowMenu"
    default: return nil
    }
    let owner = target.owner == "Window Server" ? frontmostPid() : target.pid
    guard let owner, owner != ownPid, var element = elementAt(point, ownedBy: owner) else { return nil }
    for _ in 0..<4 {
        let role = axRole(element)
        if axActions(element).contains(action) {
            let result = AXUIElementPerformAction(element, action as CFString)
            guard result == .success || result == .cannotComplete else { return nil }
            return [
                "mode": "accessibility",
                "action": action,
                "role": role ?? "",
                "name": axName(element, role: role) ?? "",
                "pid": owner,
            ]
        }
        guard let parent = axParent(element) else { break }
        element = parent
    }
    return nil
}

private func stableNumber(_ element: AXUIElement, changedFrom start: Double, timeout: Double) -> Double? {
    let deadline = Date().addingTimeInterval(timeout)
    var last = axNumber(element, "AXValue")
    var sawChange = last.map { $0 != start } ?? false
    while Date() < deadline {
        usleep(40_000)
        let now = axNumber(element, "AXValue")
        if let now, now != start { sawChange = true }
        if sawChange, now == last { return now }
        last = now
    }
    return last
}

private func sliderAncestor(_ element: AXUIElement) -> AXUIElement? {
    var current: AXUIElement? = element
    for _ in 0..<3 {
        guard let node = current else { return nil }
        if axRole(node) == "AXSlider" { return node }
        current = axParent(node)
    }
    return nil
}

private func setSlider(_ slider: AXUIElement, toward end: CGPoint, pid: Int) -> Object? {
    guard let frame = axFrame(slider), frame.width > 0, frame.height > 0,
          let minimum = axNumber(slider, "AXMinValue"),
          let maximum = axNumber(slider, "AXMaxValue"),
          maximum > minimum,
          let before = axNumber(slider, "AXValue")
    else { return nil }
    let orientation = axAttribute(slider, "AXOrientation") as? String
    let vertical = orientation.map { $0 == "AXVerticalOrientation" } ?? (frame.height > frame.width)
    let fraction = vertical ? 1 - (end.y - frame.minY) / frame.height : (end.x - frame.minX) / frame.width
    let wanted = minimum + Double(max(0, min(1, fraction))) * (maximum - minimum)
    let tolerance = (maximum - minimum) * 0.02
    let result: (Double) -> Object = { value in
        ["mode": "accessibility", "control": "slider", "value": value, "target_value": wanted, "pid": pid]
    }
    if abs(before - wanted) <= tolerance { return result(before) }

    var settable: DarwinBoolean = false
    if AXUIElementIsAttributeSettable(slider, "AXValue" as CFString, &settable) == .success, settable.boolValue,
       AXUIElementSetAttributeValue(slider, "AXValue" as CFString, NSNumber(value: wanted)) == .success,
       let now = stableNumber(slider, changedFrom: before, timeout: 0.2), abs(now - wanted) <= tolerance {
        return result(now)
    }

    var value = axNumber(slider, "AXValue") ?? before
    let actions = axActions(slider)
    var moved = false
    for _ in 0..<3 {
        let remaining = wanted - value
        if abs(remaining) <= tolerance { break }
        let action = remaining > 0 ? "AXIncrement" : "AXDecrement"
        guard actions.contains(action) else { break }
        AXUIElementPerformAction(slider, action as CFString)
        guard let stepped = stableNumber(slider, changedFrom: value, timeout: 0.3), stepped != value else { break }
        moved = true
        let step = abs(stepped - value)
        value = stepped
        let count = min(400, Int((abs(wanted - value) / step).rounded()))
        for _ in 0..<count { AXUIElementPerformAction(slider, action as CFString) }
        if count > 0 { value = stableNumber(slider, changedFrom: value, timeout: 0.4) ?? value }
    }
    return moved ? result(value) : nil
}

private func setAXPoint(_ element: AXUIElement, _ name: String, _ point: CGPoint) -> Bool {
    var value = point
    guard let ax = AXValueCreate(.cgPoint, &value) else { return false }
    return AXUIElementSetAttributeValue(element, name as CFString, ax) == .success
}

private func setAXSize(_ element: AXUIElement, _ size: CGSize) -> Bool {
    var value = size
    guard let ax = AXValueCreate(.cgSize, &value) else { return false }
    return AXUIElementSetAttributeValue(element, "AXSize" as CFString, ax) == .success
}

private func moveOrResizeWindow(_ element: AXUIElement, from start: CGPoint, to end: CGPoint, pid: Int) -> Object? {
    let role = axRole(element)
    let window: AXUIElement
    if role == "AXWindow" {
        window = element
    } else if let owner = axAttribute(element, "AXWindow"), CFGetTypeID(owner) == AXUIElementGetTypeID() {
        window = owner as! AXUIElement
    } else {
        return nil
    }
    guard let frame = axFrame(window), frame.contains(start) else { return nil }
    let dx = end.x - start.x
    let dy = end.y - start.y
    let edge: CGFloat = 6
    let left = role == "AXWindow" && start.x - frame.minX <= edge
    let right = role == "AXWindow" && frame.maxX - start.x <= edge
    let top = role == "AXWindow" && start.y - frame.minY <= edge
    let bottom = role == "AXWindow" && frame.maxY - start.y <= edge

    if left || right || top || bottom {
        var next = frame
        if left { next.origin.x += dx; next.size.width -= dx }
        if right { next.size.width += dx }
        if top { next.origin.y += dy; next.size.height -= dy }
        if bottom { next.size.height += dy }
        guard next.width >= 40, next.height >= 40 else { return nil }
        if left || top { _ = setAXPoint(window, "AXPosition", next.origin) }
        guard setAXSize(window, next.size), let now = axFrame(window), now != frame else { return nil }
        return ["mode": "accessibility", "control": "window_resize", "frame": rectObject(now), "pid": pid]
    }

    let titleBand: CGFloat = role == "AXWindow" ? 28 : 52
    let parentRole = axParent(element).flatMap(axRole)
    let dragsWindow = role == "AXWindow" || role == "AXToolbar" || (role == "AXStaticText" && parentRole == "AXWindow")
    guard dragsWindow, start.y - frame.minY <= titleBand else { return nil }
    let origin = CGPoint(x: frame.minX + dx, y: frame.minY + dy)
    guard setAXPoint(window, "AXPosition", origin), let now = axFrame(window), now.origin != frame.origin else { return nil }
    return ["mode": "accessibility", "control": "window_move", "frame": rectObject(now), "pid": pid]
}

private func dragByAccessibility(from start: CGPoint, to end: CGPoint) -> Object? {
    guard let target = windowTarget(at: start), target.appWindow, target.layer == 0,
          let element = elementAt(start, ownedBy: target.pid)
    else { return nil }
    if let slider = sliderAncestor(element) { return setSlider(slider, toward: end, pid: target.pid) }
    return moveOrResizeWindow(element, from: start, to: end, pid: target.pid)
}

private func pointList(_ a: Args, _ key: String) -> [CGPoint] {
    (a[key] as? [Any] ?? []).compactMap { item in
        guard let entry = item as? Args, let x = num(entry, "x"), let y = num(entry, "y") else { return nil }
        return CGPoint(x: x, y: y)
    }
}

private func inputHover(_ a: Args) throws -> Object {
    try requireAccessibility()
    let points = pointList(a, "points")
    guard !points.isEmpty else { throw fail("invalid_arguments", "points is required") }
    let before = cursor()
    let target = hoverAlong(points: points, intervalMs: Int(num(a, "interval_ms") ?? 0))
    let after = cursor()
    return [
        "hovered": points.count,
        "target_pid": target.map { Int($0.pid) } ?? NSNull(),
        "target_window": target.map { Int($0.window) } ?? NSNull(),
        "pointer_moved": hypot(after.x - before.x, after.y - before.y) > 0.5,
    ]
}

private func inputClickAt(_ a: Args) throws -> Object {
    try requireAccessibility()
    let point = CGPoint(x: num(a, "x") ?? 0, y: num(a, "y") ?? 0)
    let name = str(a, "button") ?? "left"
    let events = buttonEvents(name)
    let clicks = max(1, Int(num(a, "clicks") ?? 1))
    let holdMs = max(0, num(a, "hold_ms") ?? 50)
    let gapMs = max(0, num(a, "gap_ms") ?? 30)
    let flags = eventFlags(a["modifiers"])
    let hit = windowTarget(at: point)
    if !wantsBorrow(a), !borrowingPointer, let hit, hit.systemSurface, clicks == 1, flags.isEmpty,
       let pressed = pressSurface(at: point, target: hit, button: name) {
        return ["clicked": pointObject(point), "clicks": 1, "delivery": pressed]
    }
    let activated: Bool? = (hit != nil && hit!.appWindow && hit!.layer == 0 && !borrowingPointer) ? focusForClick(hit!) : nil
    let ownBorrow = !borrowingPointer
    beginPointerBorrow()
    CGWarpMouseCursorPosition(point)
    postMouse(.mouseMoved, point, .left, clickState: 0, flags: flags)
    usleep(borrowMoveSettleUs)
    for index in 1...clicks {
        let eventNumber = allocateMouseEventNumber()
        postMouse(events.down, point, events.button, clickState: Int64(index), flags: flags, eventNumber: eventNumber)
        usleep(useconds_t(holdMs * 1000))
        postMouse(events.up, point, events.button, clickState: Int64(index), flags: flags, eventNumber: eventNumber)
        if index < clicks { usleep(useconds_t(gapMs * 1000)) }
    }
    usleep(borrowUpSettleUs)
    let restored = ownBorrow ? endPointerBorrow(from: point) : false
    return [
        "clicked": pointObject(point),
        "clicks": clicks,
        "delivery": borrowedDelivery(restored, target: hit, activated: activated),
    ]
}

private func inputDragPath(_ a: Args) throws -> Object {
    try requireAccessibility()
    let points = pointList(a, "points")
    guard points.count >= 2 else { throw fail("invalid_arguments", "points needs at least a start and an end") }
    let name = str(a, "button") ?? "left"
    let events = buttonEvents(name)
    let intervalMs = max(1, Int(num(a, "interval_ms") ?? 8))
    let settleMs = max(0, num(a, "settle_ms") ?? 60)
    let start = points[0]
    let end = points[points.count - 1]
    let dragged: Object = ["from": pointObject(start), "to": pointObject(end), "frames": points.count]
    if !wantsBorrow(a), !borrowingPointer, name == "left", let adjusted = dragByAccessibility(from: start, to: end) {
        return ["dragged": dragged, "delivery": adjusted]
    }
    let hit = windowTarget(at: start)
    let activated: Bool? = (hit != nil && hit!.appWindow && hit!.layer == 0 && !borrowingPointer) ? focusForClick(hit!) : nil
    let ownBorrow = !borrowingPointer
    beginPointerBorrow()
    CGWarpMouseCursorPosition(start)
    postMouse(.mouseMoved, start, .left, clickState: 0, flags: [])
    usleep(borrowMoveSettleUs)
    let eventNumber = allocateMouseEventNumber()
    postMouse(events.down, start, events.button, clickState: 1, flags: [], eventNumber: eventNumber)
    usleep(useconds_t(settleMs * 1000))
    for point in points.dropFirst() {
        postMouse(events.drag, point, events.button, clickState: 1, flags: [], eventNumber: eventNumber)
        usleep(useconds_t(intervalMs * 1000))
    }
    usleep(useconds_t(settleMs * 1000))
    postMouse(events.up, end, events.button, clickState: 1, flags: [], eventNumber: eventNumber)
    usleep(borrowUpSettleUs)
    let restored = ownBorrow ? endPointerBorrow(from: end) : false
    return ["dragged": dragged, "delivery": borrowedDelivery(restored, target: hit, activated: activated)]
}

private func inputScrollAt(_ a: Args) throws -> Object {
    try requireAccessibility()
    let point = CGPoint(x: num(a, "x") ?? cursor().x, y: num(a, "y") ?? cursor().y)
    let unit: CGScrollEventUnit = str(a, "unit") == "pixel" ? .pixel : .line
    let dy = Int32((num(a, "dy") ?? 0).rounded())
    let dx = Int32((num(a, "dx") ?? 0).rounded())
    let scrolled: Object = ["delta_x": Int(dx), "delta_y": Int(dy)]
    if !wantsBorrow(a), !borrowingPointer, let target = backgroundTarget(at: point),
       let event = CGEvent(scrollWheelEvent2Source: nil, units: unit, wheelCount: 2, wheel1: dy, wheel2: dx, wheel3: 0) {
        event.location = point
        route(event, at: point, to: target)
        return ["scrolled": scrolled, "at": pointObject(point), "delivery": backgroundDelivery(target)]
    }
    let hit = windowTarget(at: point)
    let ownBorrow = !borrowingPointer
    beginPointerBorrow()
    CGWarpMouseCursorPosition(point)
    postMouse(.mouseMoved, point, .left, clickState: 0, flags: [])
    usleep(borrowMoveSettleUs)
    markSyntheticPointer()
    CGEvent(scrollWheelEvent2Source: nil, units: unit, wheelCount: 2, wheel1: dy, wheel2: dx, wheel3: 0)?.post(tap: .cghidEventTap)
    usleep(borrowScrollSettleUs)
    let restored = ownBorrow ? endPointerBorrow(from: point) : false
    return ["scrolled": scrolled, "at": pointObject(point), "delivery": borrowedDelivery(restored, target: hit)]
}

private func inputButtonAt(_ a: Args) throws -> Object {
    try requireAccessibility()
    let name = str(a, "button") ?? "left"
    let events = buttonEvents(name)
    let down = flag(a, "down", true)
    let flags = eventFlags(a["modifiers"])
    if down {
        let point = CGPoint(x: num(a, "x") ?? cursor().x, y: num(a, "y") ?? cursor().y)
        let hit = windowTarget(at: point)
        let activated: Bool? = (hit != nil && hit!.appWindow && hit!.layer == 0 && !borrowingPointer) ? focusForClick(hit!) : nil
        beginPointerBorrow(decouple: false)
        CGWarpMouseCursorPosition(point)
        postMouse(.mouseMoved, point, .left, clickState: 0, flags: flags)
        usleep(borrowMoveSettleUs)
        let eventNumber = allocateMouseEventNumber()
        postMouse(events.down, point, events.button, clickState: 1, flags: flags, eventNumber: eventNumber)
        borrowedPoint = point
        heldEventNumbers[name] = eventNumber
        heldButtons.removeAll { $0 == name }
        heldButtons.append(name)
        return [
            "held": pointObject(point),
            "button": name,
            "held_buttons": heldButtons,
            "delivery": borrowedDelivery(false, target: hit, activated: activated),
        ]
    }
    let point = borrowedPoint ?? cursor()
    let hit = windowTarget(at: point)
    let eventNumber = heldEventNumbers.removeValue(forKey: name) ?? 0
    postMouse(events.up, point, events.button, clickState: 1, flags: flags, eventNumber: eventNumber)
    usleep(borrowUpSettleUs)
    heldButtons.removeAll { $0 == name }
    let restored = heldButtons.isEmpty ? endPointerBorrow(from: point) : false
    return ["released": pointObject(point), "button": name, "held_buttons": heldButtons, "delivery": borrowedDelivery(restored, target: hit)]
}

private func requireAccessibility() throws {
    if !AXIsProcessTrusted() {
        throw fail("permission_required", "Accessibility permission is required to send input and read UI elements. Enable Larry Agent in System Settings → Privacy & Security → Accessibility (computer_system request_permissions shows the prompt), then retry.")
    }
}

private func runSequence(_ a: Args) throws -> Object {
    try requireAccessibility()
    guard let events = a["events"] as? [Any] else { throw fail("invalid_arguments", "events is required") }
    for item in events {
        guard let e = item as? Args else { continue }
        switch str(e, "t") ?? "" {
        case "move":
            let point = CGPoint(x: num(e, "x") ?? 0, y: num(e, "y") ?? 0)
            if let held = heldButtons.last {
                let b = buttonEvents(held)
                postMouse(b.drag, point, b.button, clickState: 1, flags: [], eventNumber: heldEventNumbers[held] ?? 0)
            } else {
                postMouse(.mouseMoved, point, .left, clickState: 0, flags: [])
            }
        case "button":
            let name = str(e, "button") ?? "left"
            let down = flag(e, "down", true)
            let b = buttonEvents(name)
            let point: CGPoint
            if let x = num(e, "x"), let y = num(e, "y") {
                point = CGPoint(x: x, y: y)
            } else {
                point = cursor()
            }
            let clickState = Int64(num(e, "click_state") ?? 1)
            let eventNumber: Int64
            if down {
                eventNumber = allocateMouseEventNumber()
                heldEventNumbers[name] = eventNumber
            } else {
                eventNumber = heldEventNumbers.removeValue(forKey: name) ?? 0
            }
            postMouse(down ? b.down : b.up, point, b.button, clickState: clickState, flags: eventFlags(e["modifiers"]), eventNumber: eventNumber)
            heldButtons.removeAll { $0 == name }
            if down { heldButtons.append(name) }
        case "scroll":
            let unit: CGScrollEventUnit = str(e, "unit") == "pixel" ? .pixel : .line
            let dy = Int32((num(e, "dy") ?? 0).rounded())
            let dx = Int32((num(e, "dx") ?? 0).rounded())
            markSyntheticPointer()
            CGEvent(scrollWheelEvent2Source: nil, units: unit, wheelCount: 2, wheel1: dy, wheel2: dx, wheel3: 0)?.post(tap: .cghidEventTap)
        case "vk":
            let code = CGKeyCode(num(e, "code") ?? 0)
            guard let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: flag(e, "down", true)) else { break }
            event.flags = eventFlags(e["modifiers"])
            event.post(tap: .cghidEventTap)
        case "char":
            let units = Array((str(e, "text") ?? "").utf16)
            guard let event = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: flag(e, "down", true)) else { break }
            event.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units)
            event.flags = eventFlags(e["modifiers"])
            event.post(tap: .cghidEventTap)
        case "sleep":
            let ms = max(0, num(e, "ms") ?? 0)
            if ms > 0 { usleep(UInt32(ms * 1000)) }
        case let other:
            throw fail("invalid_arguments", "Unknown input event type: \(other)")
        }
    }
    var result = pointObject(cursor())
    result["held_buttons"] = heldButtons
    return result
}

private func axAttribute(_ element: AXUIElement, _ name: String) -> AnyObject? {
    var value: AnyObject?
    return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
}

private func axText(_ element: AXUIElement, _ name: String) -> String? {
    guard let text = axAttribute(element, name) as? String else { return nil }
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    return trimmed.isEmpty ? nil : trimmed
}

private func axRole(_ element: AXUIElement) -> String? {
    axAttribute(element, "AXRole") as? String
}

private func axName(_ element: AXUIElement, role: String?) -> String? {
    axText(element, "AXTitle")
        ?? axText(element, "AXDescription")
        ?? (role == "AXStaticText" ? axText(element, "AXValue") : nil)
        ?? axText(element, "AXIdentifier")
}

private func axFrame(_ element: AXUIElement) -> CGRect? {
    guard let position = axAttribute(element, "AXPosition"),
          let size = axAttribute(element, "AXSize"),
          CFGetTypeID(position) == AXValueGetTypeID(),
          CFGetTypeID(size) == AXValueGetTypeID()
    else { return nil }
    var point = CGPoint.zero
    var extent = CGSize.zero
    guard AXValueGetValue(position as! AXValue, .cgPoint, &point),
          AXValueGetValue(size as! AXValue, .cgSize, &extent)
    else { return nil }
    return CGRect(origin: point, size: extent)
}

private func axChildren(_ element: AXUIElement) -> [AXUIElement] {
    (axAttribute(element, "AXChildren") as? [AXUIElement]) ?? []
}

private func isPasswordField(_ element: AXUIElement, role: String?) -> Bool {
    role == "AXTextField" && axText(element, "AXSubrole") == "AXSecureTextField"
}

private func hasPasswordText(_ element: AXUIElement) -> Bool {
    // Only positive accessibility metadata counts. Browsers can show a preview
    // before exposing a value, so zero or an unavailable attribute is inconclusive.
    if let count = axNumber(element, "AXNumberOfCharacters"), count > 0 { return true }
    guard let selection = axAttribute(element, "AXSelectedTextRange"),
          CFGetTypeID(selection) == AXValueGetTypeID() else { return false }
    var range = CFRange()
    guard AXValueGetValue(selection as! AXValue, .cfRange, &range),
          range.location >= 0, range.location != NSNotFound else { return false }
    return range.location > 0 || range.length > 0
}

private func describe(_ element: AXUIElement, role: String?, name: String?, frame: CGRect?) -> Object {
    var object: Object = ["role": role ?? "", "name": name ?? "", "frame": NSNull()]
    if let frame {
        object["frame"] = rectObject(frame)
        object["center"] = pointObject(CGPoint(x: frame.midX, y: frame.midY))
    }
    if let identifier = axText(element, "AXIdentifier") { object["automation_id"] = identifier }
    if let enabled = axAttribute(element, "AXEnabled") as? Bool, !enabled { object["enabled"] = false }
    if isPasswordField(element, role: role) {
        object["protected"] = true
        if hasPasswordText(element) { object["password_present"] = true }
    }
    return object
}

private func matchName(_ query: String?, _ candidate: String?) -> Bool {
    let q = (query ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if q.isEmpty { return true }
    let c = (candidate ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    return c == q || c.hasPrefix(q) || c.contains(q)
}

private struct WalkState {
    var visited = 0
    var truncated = false
    var results: [Object] = []
    var handles: [(element: AXUIElement, snapshot: AxElementSnapshot)] = []
}

private struct AxElementSnapshot {
    let pid: Int
    let role: String
    let name: String
    let automationId: String?
    let frame: CGRect
    let enabled: Bool
    let protectedField: Bool
}

private struct AxCachedEntry {
    let id: Int
    let element: AXUIElement
    let snapshot: AxElementSnapshot
}

private struct AxCachedTable {
    let id: String
    let pid: Int
    let windowId: String?
    let createdAt: Date
    let entries: [Int: AxCachedEntry]
}

private let axTableLock = NSLock()
private var axTables: [String: AxCachedTable] = [:]
private var axTableOrder: [String] = []
private let axTableMaxCount = 6
private let axTableTtlSeconds: TimeInterval = 30.0

private let axTextRoles: Set<String> = [
    "AXTextField", "AXTextArea", "AXSearchField", "AXComboBox",
]

private let axActionableRoles: Set<String> = [
    "AXButton", "AXCheckBox", "AXRadioButton", "AXMenuItem", "AXMenuButton",
    "AXPopUpButton", "AXLink", "AXDisclosureTriangle", "AXTab",
    "AXTextField", "AXTextArea", "AXSearchField", "AXComboBox",
    "AXCell", "AXRow", "AXSlider", "AXIncrementor", "AXColorWell",
]

private let axPrunableContainerRoles: Set<String> = [
    "AXGroup", "AXLayoutArea", "AXSplitGroup", "AXToolbar", "AXList", "AXOutline", "AXTable",
]

private func storeAxTable(pid: Int, windowId: String?, items: [(element: AXUIElement, snapshot: AxElementSnapshot)]) -> String {
    let tableId = "ax_" + String(UUID().uuidString.replacingOccurrences(of: "-", with: "").prefix(12))
    var entries: [Int: AxCachedEntry] = [:]
    entries.reserveCapacity(items.count)
    for (idx, item) in items.enumerated() {
        let refId = idx + 1
        entries[refId] = AxCachedEntry(id: refId, element: item.element, snapshot: item.snapshot)
    }
    let now = Date()
    axTableLock.lock()
    defer { axTableLock.unlock() }
    let cutoff = now.addingTimeInterval(-axTableTtlSeconds)
    axTables = axTables.filter { $0.value.createdAt > cutoff }
    axTableOrder.removeAll { axTables[$0] == nil }
    axTables[tableId] = AxCachedTable(id: tableId, pid: pid, windowId: windowId, createdAt: now, entries: entries)
    axTableOrder.append(tableId)
    while axTableOrder.count > axTableMaxCount {
        let oldest = axTableOrder.removeFirst()
        axTables.removeValue(forKey: oldest)
    }
    return tableId
}

private func lookupAxEntry(tableId: String, id: Int) -> AxCachedEntry? {
    let cutoff = Date().addingTimeInterval(-axTableTtlSeconds)
    axTableLock.lock()
    defer { axTableLock.unlock() }
    guard let table = axTables[tableId] else { return nil }
    if table.createdAt <= cutoff {
        axTables.removeValue(forKey: tableId)
        axTableOrder.removeAll { $0 == tableId }
        return nil
    }
    return table.entries[id]
}

private func walk(_ root: AXUIElement, pid: Int, role: String?, name: String?, deadline: Date, maxDepth: Int, maxNodes: Int, state: inout WalkState) {
    var queue: [(AXUIElement, Int)] = [(root, 0)]
    var head = 0
    while head < queue.count {
        if state.visited >= maxNodes || Date() > deadline {
            state.truncated = true
            return
        }
        let (element, depth) = queue[head]
        head += 1
        state.visited += 1
        if let elementRole = axRole(element),
           role == nil || elementRole.caseInsensitiveCompare(role!) == .orderedSame {
            let elementName = axName(element, role: elementRole)
            if name == nil || matchName(name, elementName), let frame = axFrame(element) {
                let desc = describe(element, role: elementRole, name: elementName, frame: frame)
                let enabled = (axAttribute(element, "AXEnabled") as? Bool) ?? true
                let snap = AxElementSnapshot(
                    pid: pid,
                    role: elementRole,
                    name: elementName ?? "",
                    automationId: axText(element, "AXIdentifier"),
                    frame: frame,
                    enabled: enabled,
                    protectedField: isPasswordField(element, role: elementRole)
                )
                state.results.append(desc)
                state.handles.append((element: element, snapshot: snap))
            }
        }
        if depth < maxDepth {
            for child in axChildren(element) { queue.append((child, depth + 1)) }
        }
    }
}

private func dedupeWithHandles(
    _ items: [Object],
    handles: [(element: AXUIElement, snapshot: AxElementSnapshot)]
) -> ([Object], [(element: AXUIElement, snapshot: AxElementSnapshot)]) {
    var seen = Set<String>()
    var outItems: [Object] = []
    var outHandles: [(element: AXUIElement, snapshot: AxElementSnapshot)] = []
    for (idx, item) in items.enumerated() {
        let center = item["center"] as? Object
        let key = "\(item["role"] ?? "")|\(item["name"] ?? "")|\(center?["x"] ?? "")|\(center?["y"] ?? "")"
        if seen.insert(key).inserted {
            outItems.append(item)
            if idx < handles.count {
                outHandles.append(handles[idx])
            }
        }
    }
    return (outItems, outHandles)
}

private func dedupe(_ items: [Object]) -> [Object] {
    var seen = Set<String>()
    return items.filter { item in
        let center = item["center"] as? Object
        let key = "\(item["role"] ?? "")|\(item["name"] ?? "")|\(center?["x"] ?? "")|\(center?["y"] ?? "")"
        return seen.insert(key).inserted
    }
}

private func applicationElement(_ pid: Int) -> AXUIElement {
    let element = AXUIElementCreateApplication(pid_t(pid))
    AXUIElementSetMessagingTimeout(element, 1.0)
    return element
}

private func appObject(pid: Int, name: String, bundleId: String) -> Object {
    ["pid": pid, "name": name, "bundle_id": bundleId]
}

private func liveApps() -> [NSRunningApplication] {
    NSWorkspace.shared.runningApplications.filter { !$0.isTerminated }
}

private func findApp(_ target: Any?) -> Object? {
    let apps = liveApps()
    var pidTarget: Int?
    if let number = target as? NSNumber {
        pidTarget = number.intValue
    } else if let text = target as? String, let value = Int(text.trimmingCharacters(in: .whitespaces)) {
        pidTarget = value
    }
    if let pid = pidTarget {
        if let app = apps.first(where: { Int($0.processIdentifier) == pid }) {
            return appObject(pid: pid, name: app.localizedName ?? "", bundleId: app.bundleIdentifier ?? "")
        }
        if let window = cgWindows().first(where: { windowPid($0) == pid }) {
            return appObject(pid: pid, name: windowOwner(window), bundleId: "")
        }
        return nil
    }
    guard let raw = target as? String else { return nil }
    let wanted = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if wanted.isEmpty { return nil }
    let info: (NSRunningApplication) -> Object = {
        appObject(pid: Int($0.processIdentifier), name: $0.localizedName ?? "", bundleId: $0.bundleIdentifier ?? "")
    }
    if let app = apps.first(where: { ($0.bundleIdentifier ?? "").lowercased() == wanted }) { return info(app) }
    if let app = apps.first(where: { ($0.localizedName ?? "").lowercased() == wanted }) { return info(app) }
    if let app = apps.first(where: { ($0.localizedName ?? "").lowercased().contains(wanted) }) { return info(app) }
    for window in cgWindows() where windowLayer(window) == 0 {
        if let pid = windowPid(window), windowOwner(window).lowercased().contains(wanted) {
            return appObject(pid: pid, name: windowOwner(window), bundleId: "")
        }
    }
    return nil
}

private func appWindows(_ pid: Int) -> [Object] {
    let front = frontmostPid()
    return cgWindows().compactMap { window in
        guard windowPid(window) == pid, windowLayer(window) == 0 else { return nil }
        var object = rectObject(windowBounds(window))
        object["title"] = window[kCGWindowName as String] as? String ?? ""
        object["active"] = front == pid
        return object
    }
}

private struct PasswordField {
    let element: AXUIElement
    let window: AXUIElement
    let origin: String?
    let loginOrigin: String?
    let pid: pid_t
    let launchDate: Date?
    let expires: Date
}

private let passwordFieldLock = NSLock()
private var passwordFields: [String: PasswordField] = [:]

private func removePasswordField(_ token: String) -> PasswordField? {
    passwordFieldLock.lock()
    defer { passwordFieldLock.unlock() }
    return passwordFields.removeValue(forKey: token)
}

private func axElement(_ element: AXUIElement, _ attribute: String) -> AXUIElement? {
    guard let value = axAttribute(element, attribute), CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
    return (value as! AXUIElement)
}

private func batchDesktopState(_ args: Args) throws -> Object {
    try requireAccessibility()
    let pid = NSWorkspace.shared.frontmostApplication.map { Int($0.processIdentifier) }
    let current = pid.flatMap { pid in
        cgWindows().first { windowPid($0) == pid && windowLayer($0) == 0 && !windowBounds($0).isEmpty }
    }
    var result: Object = ["pid": nullable(pid), "window": NSNull(), "modal": false]
    if let current, let id = current[kCGWindowNumber as String] as? NSNumber {
        result["window"] = ["id": id.stringValue, "title": current[kCGWindowName as String] as? String ?? "",
                            "frame": rectObject(windowBounds(current))]
    }
    if let x = num(args, "x"), let y = num(args, "y") {
        result["hit_window_id"] = windowTarget(at: CGPoint(x: x, y: y)).map { String($0.window) } ?? ""
    }
    guard let pid, pid == Int(num(args, "pid") ?? 0), pid != ownPid else { return result }
    let app = applicationElement(pid)
    guard let window = axElement(app, "AXFocusedWindow") else {
        // An input batch needs a verifiable focused window.
        result["window"] = NSNull()
        return result
    }
    if var details = result["window"] as? Object, let title = axText(window, "AXTitle") {
        details["title"] = title
        result["window"] = details
    }
    result["modal"] = (axAttribute(window, "AXModal") as? Bool) == true ||
        axRole(window) == "AXSheet" || axSubroleIsDialog(window) ||
        axChildren(window).contains { axRole($0) == "AXSheet" }
    if let focus = axElement(app, "AXFocusedUIElement"), let role = axRole(focus) {
        var ancestor: AXUIElement? = focus
        for _ in 0..<32 {
            guard let node = ancestor, !CFEqual(node, window) else { break }
            if axRole(node) == "AXSheet" || axSubroleIsDialog(node) {
                result["modal"] = true
                break
            }
            ancestor = axElement(node, "AXParent")
        }
        let protected = axText(focus, "AXSubrole") == "AXSecureTextField"
        var field: Object = ["role": role, "name": axName(focus, role: nil) ?? "", "protected": protected]
        if protected, hasPasswordText(focus) { field["password_present"] = true }
        if let identifier = axText(focus, "AXIdentifier") { field["automation_id"] = identifier }
        result["focused"] = field
    }
    return result
}

private func axSubroleIsDialog(_ element: AXUIElement) -> Bool {
    let subrole = axText(element, "AXSubrole")
    return subrole == "AXDialog" || subrole == "AXSystemDialog" ||
        subrole == "AXApplicationDialog" || subrole == "AXApplicationAlertDialog"
}

private struct PasswordFieldContext {
    let window: AXUIElement
    let origin: String?
    let loginScope: AXUIElement?
}

private func passwordFieldContext(_ field: AXUIElement) -> PasswordFieldContext? {
    guard isPasswordField(field, role: axRole(field)) else { return nil }
    let window = axElement(field, "AXWindow")

    var origin: String?
    var scope: AXUIElement?
    var form: AXUIElement?
    var sameOrigin = true
    var node = axElement(field, "AXParent")
    for _ in 0..<64 {
        guard let ancestor = node else { return nil }
        let role = axRole(ancestor)
        if window.map({ CFEqual(ancestor, $0) }) ?? (role == "AXWindow") {
            return PasswordFieldContext(window: ancestor, origin: origin,
                                        loginScope: sameOrigin ? scope : nil)
        }
        if origin == nil, form == nil, role == "AXForm" || axText(ancestor, "AXSubrole") == "AXLandmarkForm" {
            form = ancestor
        }
        if role == "AXWebArea" {
            let address = axAttribute(ancestor, "AXURL")
            let url = (address as? URL) ?? (address as? String).flatMap(URL.init(string:))
            guard let url, let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http",
                  let host = url.host, !host.isEmpty, url.user == nil, url.password == nil else { return nil }
            var components = URLComponents()
            components.scheme = scheme
            components.host = host.lowercased()
            components.port = url.port == (scheme == "https" ? 443 : 80) ? nil : url.port
            guard let verifiedOrigin = components.string else { return nil }
            if let origin {
                sameOrigin = sameOrigin && origin == verifiedOrigin
            } else {
                origin = verifiedOrigin
                if scheme == "https" { scope = form ?? ancestor }
            }
        }
        node = axElement(ancestor, "AXParent")
    }
    return nil
}

private func canFillPasswordField(_ field: AXUIElement) -> Bool {
    guard (axAttribute(field, "AXEnabled") as? Bool) != false else { return false }
    var settable = DarwinBoolean(false)
    return AXUIElementIsAttributeSettable(field, kAXValueAttribute as CFString, &settable) == .success && settable.boolValue
}

private func isTrustedLoginBrowser(_ app: NSRunningApplication) -> Bool {
    let requirementText: String
    switch app.bundleIdentifier {
    case "com.apple.Safari":
        requirementText = "identifier \"com.apple.Safari\" and anchor apple"
    case "com.google.Chrome":
        requirementText = "identifier \"com.google.Chrome\" and anchor apple generic and certificate leaf[subject.OU] = \"EQHXZ8M8AV\""
    default:
        return false
    }
    var requirement: SecRequirement?
    var code: SecCode?
    let attributes = [kSecGuestAttributePid as String: app.processIdentifier] as CFDictionary
    guard SecRequirementCreateWithString(requirementText as CFString, [], &requirement) == errSecSuccess,
          let requirement,
          SecCodeCopyGuestWithAttributes(nil, attributes, [], &code) == errSecSuccess,
          let code else { return false }
    return SecCodeCheckValidity(code, [], requirement) == errSecSuccess
}

private struct WebLoginField {
    let origin: String
    let accountField: AXUIElement?
    let account: String?
}

private func webLoginField(_ password: AXUIElement, context: PasswordFieldContext) -> WebLoginField? {
    guard let scope = context.loginScope, let origin = context.origin else { return nil }
    for attribute in ["AXDOMIdentifier", "AXTitle", "AXDescription", "AXValueAutofillType"] {
        let value = axText(password, attribute) ?? ""
        let name = String(value.lowercased().filter { $0.isLetter || $0.isNumber })
        if ["newpassword", "confirmpassword", "repeatpassword", "onetimecode", "verificationcode", "passcode"].contains(where: name.contains) ||
            name == "pin" || name == "otp" { return nil }
    }
    var nodes = Array(axChildren(scope).reversed())
    var accountCandidates: [AXUIElement] = []
    var foundPassword = false
    let deadline = Date().addingTimeInterval(0.6)
    for _ in 0..<240 {
        guard let node = nodes.popLast() else {
            guard foundPassword else { return nil }
            let field = accountCandidates.count == 1 ? accountCandidates.first : nil
            let value = field.flatMap { axAttribute($0, "AXValue") as? String }
            return WebLoginField(origin: origin, accountField: value == nil ? nil : field, account: value)
        }
        guard Date() < deadline else { return nil }
        let role = axRole(node)
        if role == "AXWebArea" { continue }
        if role == "AXTextField" {
            if axText(node, "AXSubrole") == "AXSecureTextField" {
                guard !foundPassword, CFEqual(node, password) else { return nil }
                foundPassword = true
            } else if !foundPassword, isAccountField(node) {
                accountCandidates.append(node)
            }
        }
        nodes.append(contentsOf: axChildren(node).reversed())
    }
    return nil
}

private func isAccountField(_ field: AXUIElement) -> Bool {
    let identifiers = ["username", "useremail", "email", "emailaddress", "login", "loginfmt",
                       "loginusername", "loginemail", "identifierid", "account", "accountname"]
    let labels = ["username", "email", "emailaddress", "emailorusername", "usernameoremail",
                  "accountname", "yourusername", "youremail", "youremailaddress"]
    for attribute in ["AXDOMIdentifier", "AXTitle", "AXDescription", "AXPlaceholderValue"] {
        guard let value = axText(field, attribute) else { continue }
        let normalized = String(value.lowercased().filter { $0.isLetter || $0.isNumber })
        if (attribute == "AXDOMIdentifier" ? identifiers : labels).contains(normalized) { return true }
    }
    return false
}

private func preparePasswordField(_ args: Args) throws -> Object {
    try requireAccessibility()
    let pid = Int(num(args, "pid") ?? 0)
    try rejectOwnApp(pid, "ui.prepare_password")
    guard let app = NSRunningApplication(processIdentifier: pid_t(pid)) else { return [:] }
    var point: CGPoint?
    if let x = num(args, "x"), let y = num(args, "y"), x.isFinite, y.isFinite {
        point = CGPoint(x: x, y: y)
    }
    let focused = axElement(applicationElement(pid), "AXFocusedUIElement")
    var candidates: [AXUIElement] = []
    if let focused { candidates.append(focused) }
    if let point, let hit = elementAt(point, ownedBy: pid) {
        candidates.append(hit)
        if let parent = axParent(hit) { candidates.append(parent) }
    }
    let signInFailed = flag(args, "sign_in_failed", false)
    for field in candidates {
        var owner: pid_t = 0
        guard AXUIElementGetPid(field, &owner) == .success, owner == app.processIdentifier,
              let context = passwordFieldContext(field),
              let frame = axFrame(field), frame.width > 0, frame.height > 0,
              point.map(frame.contains) != false else { continue }
        if !signInFailed, context.origin != nil, hasPasswordText(field) {
            return ["password_present": true]
        }
        guard canFillPasswordField(field) else { continue }
        return bindPasswordField(field, in: app, context: context, frame: frame)
    }
    return [:]
}

private func bindPasswordField(_ field: AXUIElement, in app: NSRunningApplication, context: PasswordFieldContext, frame: CGRect) -> Object {
    let token = UUID().uuidString
    let now = Date()
    let login = context.loginScope != nil && isTrustedLoginBrowser(app) ? webLoginField(field, context: context) : nil
    let binding = PasswordField(element: field, window: context.window, origin: context.origin,
                                loginOrigin: login?.origin,
                                pid: app.processIdentifier, launchDate: app.launchDate, expires: now.addingTimeInterval(305))
    passwordFieldLock.lock()
    passwordFields = passwordFields.filter { $0.value.expires > now }
    if passwordFields.count >= 32, let oldest = passwordFields.min(by: { $0.value.expires < $1.value.expires }) {
        passwordFields.removeValue(forKey: oldest.key)
    }
    passwordFields[token] = binding
    passwordFieldLock.unlock()
    var destination: Object = ["app": app.localizedName ?? app.bundleIdentifier ?? "Application"]
    if let origin = context.origin { destination["origin"] = origin }
    var output: Object = ["token": token, "frame": rectObject(frame), "destination": destination]
    if let login {
        var metadata: Object = ["origin": login.origin]
        if let account = login.account { metadata["account"] = account }
        output["login"] = metadata
    }
    return output
}

private func fillPasswordField(_ args: Args) -> Object {
    guard let token = str(args, "token"),
          let password = args["password"] as? String, !password.isEmpty, password.utf16.count <= 4096,
          let binding = removePasswordField(token), binding.expires > Date(),
          let app = NSRunningApplication(processIdentifier: binding.pid), app.launchDate == binding.launchDate,
          let context = passwordFieldContext(binding.element),
          CFEqual(context.window, binding.window), context.origin == binding.origin,
          canFillPasswordField(binding.element)
    else { return ["filled": false] }
    if args["require_account_field"] as? Bool == true, hasPasswordText(binding.element) {
        return ["filled": false]
    }
    if let account = str(args, "account") {
        guard !account.isEmpty, account.utf16.count <= 512,
              let origin = binding.loginOrigin, let login = webLoginField(binding.element, context: context),
              login.origin == origin else { return ["filled": false] }
        if let field = login.accountField, let current = login.account {
            if current.isEmpty {
                guard AXUIElementSetAttributeValue(field, kAXValueAttribute as CFString, account as CFString) == .success,
                      let updated = passwordFieldContext(binding.element),
                      CFEqual(updated.window, binding.window),
                      let updatedLogin = webLoginField(binding.element, context: updated),
                      updatedLogin.origin == origin, updatedLogin.account == account,
                      let updatedField = updatedLogin.accountField, CFEqual(updatedField, field)
                else { return ["filled": false] }
            } else if current != account {
                return ["filled": false]
            }
        } else if args["require_account_field"] as? Bool == true {
            return ["filled": false]
        }
    }
    let result = AXUIElementSetAttributeValue(binding.element, kAXValueAttribute as CFString, password as CFString)
    return ["filled": result == .success]
}

private func uiFind(_ a: Args) throws -> Object {
    try requireAccessibility()
    let pid = Int(num(a, "pid") ?? 0)
    try rejectOwnApp(pid, "ui.find")
    let app = applicationElement(pid)
    var roots: [AXUIElement] = [app]
    if let title = str(a, "window_title") {
        let wanted = title.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let windows = (axAttribute(app, "AXWindows") as? [AXUIElement]) ?? []
        roots = windows.filter { (axName($0, role: "AXWindow") ?? "").lowercased().contains(wanted) }
    }
    var state = WalkState()
    let deadline = Date().addingTimeInterval(max(0.5, num(a, "timeout") ?? 5))
    let maxDepth = Int(num(a, "max_depth") ?? Double(maxDepthDefault))
    let maxNodes = Int(num(a, "max_nodes") ?? Double(maxNodesDefault))
    for root in roots {
        walk(root, pid: pid, role: str(a, "role"), name: str(a, "name"), deadline: deadline, maxDepth: maxDepth, maxNodes: maxNodes, state: &state)
        if state.truncated { break }
    }
    let (uniqueMatches, uniqueHandles) = dedupeWithHandles(state.results, handles: state.handles)
    var annotatedMatches = uniqueMatches
    var tableId: String? = nil
    if !uniqueHandles.isEmpty {
        let tid = storeAxTable(pid: pid, windowId: nil, items: uniqueHandles)
        tableId = tid
        for idx in 0..<min(annotatedMatches.count, uniqueHandles.count) {
            annotatedMatches[idx]["ref_id"] = idx + 1
        }
    }
    var response: Object = [
        "matches": annotatedMatches,
        "visited": state.visited,
        "roots": roots.count,
        "truncated": state.truncated,
    ]
    if let tableId { response["table_id"] = tableId }
    return response
}

private func resolveSingleAXWindow(app: AXUIElement, pid: Int, windowId: String?, windowTitle: String?, windowFrame: CGRect?) -> (window: AXUIElement, id: String?, title: String, frame: CGRect)? {
    if let wid = windowId, let widNum = Int(wid) {
        if let cgWin = cgWindows().first(where: { windowPid($0) == pid && ($0[kCGWindowNumber as String] as? Int) == widNum }) {
            let bounds = windowBounds(cgWin)
            if let axWin = matchingAXWindow(app, bounds) {
                let title = axText(axWin, "AXTitle") ?? (cgWin[kCGWindowName as String] as? String ?? "")
                return (axWin, wid, title, axFrame(axWin) ?? bounds)
            }
        }
    }
    if let wantedTitle = windowTitle?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(), !wantedTitle.isEmpty {
        let windows = (axAttribute(app, "AXWindows") as? [AXUIElement]) ?? []
        if let axWin = windows.first(where: { (axText($0, "AXTitle") ?? "").lowercased().contains(wantedTitle) }),
           let frame = axFrame(axWin) ?? windowFrame {
            return (axWin, windowId, axText(axWin, "AXTitle") ?? "", frame)
        }
    }
    if let focused = axElement(app, "AXFocusedWindow"), let frame = axFrame(focused) ?? windowFrame {
        return (focused, windowId, axText(focused, "AXTitle") ?? "", frame)
    }
    if let main = axElement(app, "AXMainWindow"), let frame = axFrame(main) ?? windowFrame {
        return (main, windowId, axText(main, "AXTitle") ?? "", frame)
    }
    if let first = ((axAttribute(app, "AXWindows") as? [AXUIElement]) ?? []).first, let frame = axFrame(first) ?? windowFrame {
        return (first, windowId, axText(first, "AXTitle") ?? "", frame)
    }
    return nil
}

private func cleanInlineText(_ value: String?, maxLen: Int) -> String {
    guard let raw = value else { return "" }
    let squashed = raw
        .replacingOccurrences(of: "\r\n", with: " ")
        .replacingOccurrences(of: "\n", with: " ")
        .replacingOccurrences(of: "\r", with: " ")
        .replacingOccurrences(of: "\t", with: " ")
        .trimmingCharacters(in: .whitespacesAndNewlines)
    if squashed.count <= maxLen { return squashed }
    return String(squashed.prefix(maxLen))
}

private func uiSnapshot(_ a: Args) throws -> Object {
    try requireAccessibility()
    let started = Date()
    let pid = Int(num(a, "pid") ?? 0)
    guard pid > 0 else { throw fail("invalid_arguments", "pid is required") }
    try rejectOwnApp(pid, "ui.snapshot")

    let windowId = str(a, "window_id")
    let windowTitle = str(a, "window_title")
    var requestedFrame: CGRect? = nil
    if let arr = a["window_frame"] as? [NSNumber], arr.count == 4 {
        let vals = arr.map { $0.doubleValue }
        if vals[2] > 0 && vals[3] > 0 {
            requestedFrame = CGRect(x: vals[0], y: vals[1], width: vals[2], height: vals[3])
        }
    }

    let app = applicationElement(pid)
    guard let targetWin = resolveSingleAXWindow(app: app, pid: pid, windowId: windowId, windowTitle: windowTitle, windowFrame: requestedFrame) else {
        return [
            "single_window": false,
            "pid": pid,
            "elements": [],
            "total_found": 0,
            "visited": 0,
            "truncated": false,
            "duration_ms": Int((Date().timeIntervalSince(started) * 1000).rounded()),
        ]
    }

    let clipFrame = requestedFrame ?? targetWin.frame
    let expandedClip = clipFrame.insetBy(dx: -4, dy: -4)
    let maxElements = max(1, min(150, Int(num(a, "max_elements") ?? 100)))
    let maxNodes = max(100, min(4000, Int(num(a, "max_nodes") ?? 2500)))
    let maxDepth = max(4, min(18, Int(num(a, "max_depth") ?? 14)))
    let timeoutS = max(0.05, min(2.0, num(a, "timeout") ?? 0.25))
    let deadline = started.addingTimeInterval(timeoutS)
    let focusedEl = axElement(app, "AXFocusedUIElement")

    struct Candidate {
        let element: AXUIElement
        let snapshot: AxElementSnapshot
        let object: Object
        let actionable: Bool
        let enabled: Bool
        let rowKey: Int
        let xKey: Double
    }

    var queue: [(AXUIElement, Int)] = [(targetWin.window, 0)]
    var head = 0
    var visited = 0
    var truncated = false
    var seenKeys = Set<String>()
    var candidates: [Candidate] = []
    let candidateCap = maxElements * 3

    while head < queue.count {
        if visited >= maxNodes || Date() > deadline || candidates.count >= candidateCap {
            if head < queue.count { truncated = true }
            break
        }
        let (el, depth) = queue[head]
        head += 1
        visited += 1

        let role = axRole(el) ?? ""
        let secure = isPasswordField(el, role: role)
        let frame = axFrame(el)

        if let f = frame, f.width > 0, f.height > 0, axPrunableContainerRoles.contains(role), !expandedClip.intersects(f) {
            continue
        }

        let isActionableRole = axActionableRoles.contains(role)
        let isFocused = focusedEl.map { CFEqual($0, el) } ?? false

        if let f = frame, f.width > 0, f.height > 0, expandedClip.contains(CGPoint(x: f.midX, y: f.midY)) {
            let name = cleanInlineText(axName(el, role: role), maxLen: 80)
            let placeholder = axTextRoles.contains(role) ? cleanInlineText(axText(el, "AXPlaceholderValue"), maxLen: 60) : ""
            let displayName = !name.isEmpty ? name : placeholder
            let automationId = axText(el, "AXIdentifier")
            let valueStr: String = {
                if secure { return "" }
                if axTextRoles.contains(role) || role == "AXCheckBox" || role == "AXRadioButton" || role == "AXPopUpButton" || role == "AXSlider" {
                    if let s = axAttribute(el, "AXValue") as? String { return cleanInlineText(s, maxLen: 60) }
                    if let n = axAttribute(el, "AXValue") as? NSNumber { return n.stringValue }
                }
                return ""
            }()
            let includeActionable = isActionableRole || secure
            let hasPressFallback = !includeActionable && !displayName.isEmpty && role != "AXWindow" && role != "AXApplication" && axActions(el).contains("AXPress")
            let isActionable = includeActionable || hasPressFallback

            if isActionable && (!displayName.isEmpty || !valueStr.isEmpty || automationId != nil || axTextRoles.contains(role) || secure) {
                let enabled = (axAttribute(el, "AXEnabled") as? Bool) ?? true
                let dedupeKey = "\(role)|\(displayName)|\(Int(f.midX.rounded()))|\(Int(f.midY.rounded()))"
                if seenKeys.insert(dedupeKey).inserted {
                    var obj: Object = [
                        "role": role,
                        "name": displayName,
                        "center": pointObject(CGPoint(x: f.midX, y: f.midY)),
                        "frame": rectObject(f),
                    ]
                    if !valueStr.isEmpty && valueStr != displayName { obj["value"] = valueStr }
                    if let aid = automationId, !aid.isEmpty { obj["automation_id"] = cleanInlineText(aid, maxLen: 60) }
                    if !enabled { obj["enabled"] = false }
                    if isFocused { obj["focused"] = true }
                    if secure {
                        obj["protected"] = true
                        if hasPasswordText(el) { obj["password_present"] = true }
                    }
                    let snap = AxElementSnapshot(
                        pid: pid,
                        role: role,
                        name: displayName,
                        automationId: automationId,
                        frame: f,
                        enabled: enabled,
                        protectedField: secure
                    )
                    candidates.append(Candidate(
                        element: el,
                        snapshot: snap,
                        object: obj,
                        actionable: isActionable,
                        enabled: enabled,
                        rowKey: Int((f.midY / 8.0).rounded()),
                        xKey: Double(f.midX)
                    ))
                }
            }
        }

        if secure { continue }
        if depth < maxDepth {
            for child in axChildren(el) {
                queue.append((child, depth + 1))
            }
        }
    }

    candidates.sort { a, b in
        if a.enabled != b.enabled { return a.enabled && !b.enabled }
        if a.actionable != b.actionable { return a.actionable && !b.actionable }
        if a.rowKey != b.rowKey { return a.rowKey < b.rowKey }
        return a.xKey < b.xKey
    }

    let totalFound = candidates.count
    let clipped = Array(candidates.prefix(maxElements))
    if totalFound > clipped.count { truncated = true }

    let handleItems = clipped.map { (element: $0.element, snapshot: $0.snapshot) }
    let tableId = storeAxTable(pid: pid, windowId: targetWin.id, items: handleItems)

    var elementsOut: [Object] = []
    elementsOut.reserveCapacity(clipped.count)
    for (idx, c) in clipped.enumerated() {
        var obj = c.object
        obj["id"] = idx + 1
        elementsOut.append(obj)
    }

    var out: Object = [
        "single_window": true,
        "table_id": tableId,
        "pid": pid,
        "window_title": targetWin.title,
        "window_frame": rectObject(clipFrame),
        "elements": elementsOut,
        "total_found": totalFound,
        "visited": visited,
        "truncated": truncated,
        "duration_ms": Int((Date().timeIntervalSince(started) * 1000).rounded()),
    ]
    if let wid = targetWin.id { out["window_id"] = wid }
    return out
}

private func normalizeAXInsertText(_ s: String) -> String {
    s.replacingOccurrences(of: "\r\n", with: "\n")
        .replacingOccurrences(of: "\r", with: "\n")
        .replacingOccurrences(of: "\u{00A0}", with: " ")
}

private func axOccurrenceCount(of needle: String, in haystack: String) -> Int {
    guard !needle.isEmpty else { return 0 }
    var count = 0
    var start = haystack.startIndex
    while let range = haystack.range(of: needle, range: start..<haystack.endIndex) {
        count += 1
        start = range.upperBound
    }
    return count
}

private func didAXTextInsert(_ text: String, before: String, after: String, requireCountIncrease: Bool) -> Bool {
    let normText = normalizeAXInsertText(text)
    guard !normText.isEmpty else { return false }
    let normBefore = normalizeAXInsertText(before)
    let normAfter = normalizeAXInsertText(after)
    guard normAfter != normBefore, normAfter.contains(normText) else { return false }
    if requireCountIncrease && normBefore.contains(normText) {
        return axOccurrenceCount(of: normText, in: normAfter) > axOccurrenceCount(of: normText, in: normBefore)
    }
    return true
}

private func waitForAXTextValue(_ element: AXUIElement, text: String, before: String, requireCountIncrease: Bool) -> Bool {
    for attempt in 0...16 {
        let after = (axAttribute(element, "AXValue") as? String) ?? ""
        if didAXTextInsert(text, before: before, after: after, requireCountIncrease: requireCountIncrease) {
            return true
        }
        if attempt < 16 { usleep(10_000) }
    }
    return false
}

private func axNativeInsertText(_ element: AXUIElement, text: String) -> String? {
    guard !text.isEmpty else { return nil }
    let before = (axAttribute(element, "AXValue") as? String) ?? ""
    var settable: DarwinBoolean = false
    if AXUIElementIsAttributeSettable(element, kAXSelectedTextAttribute as CFString, &settable) == .success,
       settable.boolValue,
       AXUIElementSetAttributeValue(element, kAXSelectedTextAttribute as CFString, text as CFString) == .success,
       waitForAXTextValue(element, text: text, before: before, requireCountIncrease: false) {
        return "AXSelectedText"
    }
    settable = false
    let nextValue = (before == "\n" || before == "\r\n") && !text.hasPrefix("\n") ? text : before + text
    if AXUIElementIsAttributeSettable(element, kAXValueAttribute as CFString, &settable) == .success,
       settable.boolValue,
       AXUIElementSetAttributeValue(element, kAXValueAttribute as CFString, nextValue as CFString) == .success,
       waitForAXTextValue(element, text: text, before: before, requireCountIncrease: true) {
        return "AXValue"
    }
    return nil
}

private func uiActRef(_ a: Args) throws -> Object {
    try requireAccessibility()
    guard let tableId = str(a, "table_id"), !tableId.isEmpty,
          let refId = num(a, "id").map({ Int($0.rounded()) }), refId >= 1
    else {
        throw fail("invalid_arguments", "table_id and positive id are required.")
    }
    let action = str(a, "action") ?? "press"
    let button = str(a, "button") ?? "left"
    let clicks = max(1, Int(num(a, "clicks") ?? 1))
    let borrow = flag(a, "borrow_pointer", false)
    let submit = flag(a, "submit", false)

    guard let entry = lookupAxEntry(tableId: tableId, id: refId) else {
        throw fail("stale_target", "AX element table '\(tableId)' expired or ref #\(refId) not found; re-observe the window.")
    }
    let snap = entry.snapshot
    try rejectOwnApp(snap.pid, "ui.act_ref")

    var livePid: pid_t = 0
    guard AXUIElementGetPid(entry.element, &livePid) == .success, Int(livePid) == snap.pid else {
        throw fail("stale_target", "Element #\(refId) no longer belongs to pid \(snap.pid).")
    }
    guard let liveRole = axRole(entry.element), liveRole == snap.role else {
        throw fail("stale_target", "Element #\(refId) role changed or element disappeared.")
    }
    guard let liveFrame = axFrame(entry.element), liveFrame.width > 0, liveFrame.height > 0 else {
        throw fail("stale_target", "Element #\(refId) has no valid on-screen frame.")
    }
    let drift = hypot(liveFrame.midX - snap.frame.midX, liveFrame.midY - snap.frame.midY)
    if drift > 16.0 {
        throw fail("stale_target", "Element #\(refId) moved by \(Int(drift.rounded()))pt since snapshot.")
    }
    let liveName = cleanInlineText(axName(entry.element, role: liveRole), maxLen: 80)
    if !snap.name.isEmpty && !liveName.isEmpty && liveName != snap.name {
        throw fail("stale_target", "Element #\(refId) label changed from '\(snap.name)' to '\(liveName)'.")
    }
    let liveEnabled = (axAttribute(entry.element, "AXEnabled") as? Bool) ?? true
    if action != "focus" && !liveEnabled {
        throw fail("element_disabled", "Element #\(refId) is disabled.")
    }

    let center = CGPoint(x: liveFrame.midX, y: liveFrame.midY)
    let elemDesc = describe(entry.element, role: liveRole, name: liveName.isEmpty ? snap.name : liveName, frame: liveFrame)

    if action == "focus" {
        if !borrow && AXUIElementSetAttributeValue(entry.element, kAXFocusedAttribute as CFString, kCFBooleanTrue) == .success {
            return [
                "acted": "focus",
                "ref_id": refId,
                "table_id": tableId,
                "center": pointObject(center),
                "target": elemDesc,
                "delivery": [
                    "mode": "accessibility",
                    "action": "AXFocused",
                    "role": liveRole,
                    "name": liveName.isEmpty ? snap.name : liveName,
                    "pid": snap.pid,
                ],
            ]
        }
        var fallback = try inputClickAt([
            "x": Double(center.x), "y": Double(center.y),
            "button": "left", "clicks": 1, "delivery": "borrow",
        ])
        if var del = fallback["delivery"] as? Object {
            del["fallback_from"] = "accessibility"
            fallback["delivery"] = del
        }
        fallback["acted"] = "focus"
        fallback["ref_id"] = refId
        fallback["table_id"] = tableId
        fallback["center"] = pointObject(center)
        fallback["target"] = elemDesc
        return fallback
    }

    if action == "type" {
        guard let text = str(a, "text"), !text.isEmpty else {
            throw fail("invalid_arguments", "action=type requires non-empty text.")
        }
        if snap.protectedField || isPasswordField(entry.element, role: liveRole) {
            throw fail("protected_field", "Refusing to type into protected password field #\(refId); use computer_handoff.")
        }
        _ = AXUIElementSetAttributeValue(entry.element, kAXFocusedAttribute as CFString, kCFBooleanTrue)
        if !borrow, let via = axNativeInsertText(entry.element, text: text) {
            var submitted = false
            var needsSubmitKey = false
            if submit {
                if axActions(entry.element).contains("AXConfirm"),
                   AXUIElementPerformAction(entry.element, "AXConfirm" as CFString) == .success {
                    submitted = true
                } else {
                    needsSubmitKey = true
                }
            }
            return [
                "acted": "type",
                "ref_id": refId,
                "table_id": tableId,
                "typed": text,
                "submitted": submitted,
                "needs_submit_key": needsSubmitKey,
                "center": pointObject(center),
                "target": elemDesc,
                "delivery": [
                    "mode": "accessibility",
                    "action": via,
                    "role": liveRole,
                    "name": liveName.isEmpty ? snap.name : liveName,
                    "pid": snap.pid,
                ],
            ]
        }
        return [
            "acted": "type",
            "ref_id": refId,
            "table_id": tableId,
            "fallback_required": true,
            "center": pointObject(center),
            "target": elemDesc,
            "delivery": ["mode": "fallback_required", "pid": snap.pid],
        ]
    }

    // Default action: "press"
    if !borrow && clicks == 1 {
        if button == "left" {
            if axTextRoles.contains(liveRole) {
                if AXUIElementSetAttributeValue(entry.element, kAXFocusedAttribute as CFString, kCFBooleanTrue) == .success {
                    return [
                        "acted": "press",
                        "ref_id": refId,
                        "table_id": tableId,
                        "clicked": pointObject(center),
                        "center": pointObject(center),
                        "clicks": 1,
                        "target": elemDesc,
                        "delivery": [
                            "mode": "accessibility",
                            "action": "AXFocused",
                            "role": liveRole,
                            "name": liveName.isEmpty ? snap.name : liveName,
                            "pid": snap.pid,
                        ],
                    ]
                }
            } else {
                var current: AXUIElement? = entry.element
                for _ in 0..<3 {
                    guard let node = current else { break }
                    if axActions(node).contains("AXPress") {
                        let res = AXUIElementPerformAction(node, "AXPress" as CFString)
                        if res == .success {
                            return [
                                "acted": "press",
                                "ref_id": refId,
                                "table_id": tableId,
                                "clicked": pointObject(center),
                                "center": pointObject(center),
                                "clicks": 1,
                                "target": elemDesc,
                                "delivery": [
                                    "mode": "accessibility",
                                    "action": "AXPress",
                                    "role": liveRole,
                                    "name": liveName.isEmpty ? snap.name : liveName,
                                    "pid": snap.pid,
                                ],
                            ]
                        }
                        break
                    }
                    current = axParent(node)
                }
            }
        } else if button == "right" {
            if axActions(entry.element).contains("AXShowMenu"),
               AXUIElementPerformAction(entry.element, "AXShowMenu" as CFString) == .success {
                return [
                    "acted": "press",
                    "ref_id": refId,
                    "table_id": tableId,
                    "clicked": pointObject(center),
                    "center": pointObject(center),
                    "clicks": 1,
                    "target": elemDesc,
                    "delivery": [
                        "mode": "accessibility",
                        "action": "AXShowMenu",
                        "role": liveRole,
                        "name": liveName.isEmpty ? snap.name : liveName,
                        "pid": snap.pid,
                    ],
                ]
            }
        }
    }

    var fallback = try inputClickAt([
        "x": Double(center.x),
        "y": Double(center.y),
        "button": button,
        "clicks": clicks,
        "delivery": "borrow",
    ])
    if var del = fallback["delivery"] as? Object {
        if !borrow { del["fallback_from"] = "accessibility" }
        fallback["delivery"] = del
    }
    fallback["acted"] = "press"
    fallback["ref_id"] = refId
    fallback["table_id"] = tableId
    fallback["center"] = pointObject(center)
    fallback["target"] = elemDesc
    return fallback
}

private func centerX(_ item: Object) -> Double {
    ((item["center"] as? Object)?["x"] as? Double) ?? 0
}

private func dock(_ name: String?) throws -> Object {
    try requireAccessibility()
    guard let dockApp = liveApps().first(where: { $0.bundleIdentifier == "com.apple.dock" }) else {
        throw fail("not_found", "The Dock process is not reachable.")
    }
    var state = WalkState()
    walk(applicationElement(Int(dockApp.processIdentifier)), pid: Int(dockApp.processIdentifier), role: "AXDockItem", name: name, deadline: Date().addingTimeInterval(5), maxDepth: maxDepthDefault, maxNodes: maxNodesDefault, state: &state)
    let icons = dedupe(state.results).sorted { centerX($0) < centerX($1) }
    return ["icons": icons]
}

private func menubar(_ menu: String?) throws -> Object {
    try requireAccessibility()
    guard let pid = frontmostPid() else { throw fail("not_found", "No frontmost app.") }
    try rejectOwnApp(Int(pid), "ui.menubar")
    guard let bar = axAttribute(applicationElement(pid), "AXMenuBar"), CFGetTypeID(bar) == AXUIElementGetTypeID() else {
        throw fail("not_found", "pid \(pid) has no accessible menu bar.")
    }
    let wanted = menu?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
    var items: [Object] = []
    for item in axChildren(bar as! AXUIElement) where axRole(item) == "AXMenuBarItem" {
        let title = axName(item, role: "AXMenuBarItem") ?? ""
        if !wanted.isEmpty && !title.lowercased().contains(wanted) { continue }
        guard let frame = axFrame(item) else { continue }
        items.append(["menu": title, "frame": rectObject(frame), "center": pointObject(CGPoint(x: frame.midX, y: frame.midY))])
    }
    return ["app_pid": pid, "items": items]
}

private func hitTest(x: Double, y: Double) throws -> Object {
    try requireAccessibility()
    var found: AXUIElement?
    let error = AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(x), Float(y), &found)
    guard error == .success, let element = found else {
        throw fail("not_found", "No accessible element at (\(x), \(y)) (AXError \(error.rawValue)).")
    }
    var hitPid: pid_t = 0
    if AXUIElementGetPid(element, &hitPid) == .success {
        try rejectOwnApp(Int(hitPid), "ui.hit_test")
    }
    let role = axRole(element)
    var result: Object = ["element": describe(element, role: role, name: axName(element, role: role), frame: axFrame(element))]
    if let window = axAttribute(element, "AXWindow"), CFGetTypeID(window) == AXUIElementGetTypeID() {
        result["window_title"] = nullable(axName(window as! AXUIElement, role: "AXWindow"))
    } else {
        result["window_title"] = NSNull()
    }
    var pid: pid_t = 0
    if AXUIElementGetPid(element, &pid) == .success { result["pid"] = Int(pid) }
    return result
}

private struct MacFrameGate {
    static let cols = 256
    static let rows = 160
    var threshold = 6
    var last: [UInt8]? = nil

    static func sampleBGRA(bytes: UnsafeRawPointer, width: Int, height: Int, bytesPerRow: Int) -> [UInt8] {
        var out = [UInt8](repeating: 0, count: cols * rows)
        guard width > 0, height > 0, bytesPerRow >= width * 4 else { return out }
        let p = bytes.assumingMemoryBound(to: UInt8.self)
        var xs = [Int](repeating: 0, count: cols)
        for c in 0..<cols {
            xs[c] = min(width - 1, (c * width + width / 2) / cols) * 4
        }
        for r in 0..<rows {
            let rowPtr = p.advanced(by: min(height - 1, (r * height + height / 2) / rows) * bytesPerRow)
            let rowBase = r * cols
            for c in 0..<cols {
                let o = xs[c]
                let b = Int(rowPtr[o])
                let g = Int(rowPtr[o + 1])
                let red = Int(rowPtr[o + 2])
                out[rowBase + c] = UInt8((b * 29 + g * 150 + red * 77) >> 8)
            }
        }
        return out
    }

    mutating func feed(_ grid: [UInt8], bounds: CGRect) -> CGRect? {
        guard let prev = last, prev.count == grid.count else {
            last = grid
            return bounds
        }
        var minC = Int.max
        var minR = Int.max
        var maxC = -1
        var maxR = -1
        for i in 0..<grid.count {
            if abs(Int(grid[i]) - Int(prev[i])) > threshold {
                let r = i / Self.cols
                let c = i % Self.cols
                if c < minC { minC = c }
                if c > maxC { maxC = c }
                if r < minR { minR = r }
                if r > maxR { maxR = r }
            }
        }
        guard maxC >= 0 else { return nil }
        last = grid
        let cw = bounds.width / CGFloat(Self.cols)
        let rh = bounds.height / CGFloat(Self.rows)
        let x = bounds.minX + CGFloat(minC) * cw
        let y = bounds.minY + CGFloat(minR) * rh
        let w = CGFloat(maxC - minC + 1) * cw
        let h = CGFloat(maxR - minR + 1) * rh
        return CGRect(x: x, y: y, width: w, height: h)
    }

    mutating func reset() {
        last = nil
    }
}

private struct MacFrameChangeEntry {
    let seq: UInt64
    let rect: CGRect
}

@available(macOS 12.3, *)
private final class MacMemoryCaptureManager: NSObject, SCStreamOutput, SCStreamDelegate {
    static let shared = MacMemoryCaptureManager()

    private let streamQueue = DispatchQueue(label: "jellybot.cu.scstream")
    private let ciContext = CIContext(options: [.cacheIntermediates: false])
    private let cond = NSCondition()

    private var stream: SCStream?
    private var running = false
    private var starting = false
    private var displayBounds: CGRect = CGDisplayBounds(CGMainDisplayID())
    private var latestImage: CGImage?
    private var latestSeq: UInt64 = 0
    private var latestChangedRect: CGRect?
    private var changeHistory: [MacFrameChangeEntry] = []
    private var gate = MacFrameGate()
    private var lastAccessAt = Date()
    private var idleTimer: DispatchSourceTimer?

    private let idleTimeoutSeconds: TimeInterval = 20.0

    func currentSeq() -> UInt64 {
        cond.lock()
        defer { cond.unlock() }
        return latestSeq
    }

    func ensureStarted(waitFirstSeconds: TimeInterval = 1.2) -> Bool {
        cond.lock()
        lastAccessAt = Date()
        if running && latestImage != nil {
            cond.unlock()
            return true
        }
        if starting {
            let deadline = Date().addingTimeInterval(waitFirstSeconds)
            while starting && Date() < deadline {
                cond.wait(until: deadline)
            }
            let ok = running && latestImage != nil
            cond.unlock()
            return ok
        }
        starting = true
        cond.unlock()

        let startSuccess = startStreamSync(waitFirstSeconds: waitFirstSeconds)
        cond.lock()
        starting = false
        cond.broadcast()
        cond.unlock()
        return startSuccess
    }

    private func startStreamSync(waitFirstSeconds: TimeInterval) -> Bool {
        guard CGPreflightScreenCaptureAccess() else { return false }

        let contentSem = DispatchSemaphore(value: 0)
        var fetchedContent: SCShareableContent?
        SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: true) { content, _ in
            fetchedContent = content
            contentSem.signal()
        }
        guard contentSem.wait(timeout: .now() + 1.5) == .success, let content = fetchedContent else {
            return false
        }
        let mainId = CGMainDisplayID()
        guard let scDisplay = content.displays.first(where: { $0.displayID == mainId }) ?? content.displays.first else {
            return false
        }

        let bounds = CGDisplayBounds(scDisplay.displayID)
        var scale = 1.0
        if let mode = CGDisplayCopyDisplayMode(scDisplay.displayID), bounds.width > 0, mode.pixelWidth > 0 {
            scale = Double(mode.pixelWidth) / Double(bounds.width)
        }

        let filter = SCContentFilter(display: scDisplay, excludingWindows: [])
        let cfg = SCStreamConfiguration()
        cfg.width = max(1, Int((Double(bounds.width) * scale).rounded()))
        cfg.height = max(1, Int((Double(bounds.height) * scale).rounded()))
        cfg.minimumFrameInterval = CMTime(value: 1, timescale: 8)
        cfg.pixelFormat = kCVPixelFormatType_32BGRA
        cfg.showsCursor = true
        cfg.queueDepth = 2

        let s = SCStream(filter: filter, configuration: cfg, delegate: self)
        do {
            try s.addStreamOutput(self, type: .screen, sampleHandlerQueue: streamQueue)
        } catch {
            return false
        }

        let startSem = DispatchSemaphore(value: 0)
        var startErr: Error?
        s.startCapture { err in
            startErr = err
            startSem.signal()
        }
        guard startSem.wait(timeout: .now() + 1.5) == .success, startErr == nil else {
            return false
        }

        cond.lock()
        stream = s
        running = true
        displayBounds = bounds
        gate.reset()
        scheduleIdleCheckLocked()
        let deadline = Date().addingTimeInterval(waitFirstSeconds)
        while latestImage == nil && running && Date() < deadline {
            cond.wait(until: deadline)
        }
        let hasFrame = latestImage != nil
        cond.unlock()
        return hasFrame
    }

    private func scheduleIdleCheckLocked() {
        idleTimer?.cancel()
        let timer = DispatchSource.makeTimerSource(queue: streamQueue)
        timer.schedule(deadline: .now() + 5.0, repeating: 5.0)
        timer.setEventHandler { [weak self] in
            self?.stopIfIdle()
        }
        timer.resume()
        idleTimer = timer
    }

    private func stopIfIdle() {
        cond.lock()
        let shouldStop = running && Date().timeIntervalSince(lastAccessAt) >= idleTimeoutSeconds
        let activeStream = shouldStop ? stream : nil
        if shouldStop {
            running = false
            stream = nil
            latestImage = nil
            gate.reset()
            idleTimer?.cancel()
            idleTimer = nil
            cond.broadcast()
        }
        cond.unlock()
        activeStream?.stopCapture { _ in }
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        cond.lock()
        if self.stream === stream {
            self.running = false
            self.stream = nil
            self.latestImage = nil
            self.gate.reset()
            self.cond.broadcast()
        }
        cond.unlock()
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sb: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, sb.isValid, let pb = sb.imageBuffer else { return }
        let attachments = CMSampleBufferGetSampleAttachmentsArray(sb, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]]
        if let raw = attachments?.first?[.status] as? Int,
           let status = SCFrameStatus(rawValue: raw),
           status != .complete {
            return
        }

        let w = CVPixelBufferGetWidth(pb)
        let h = CVPixelBufferGetHeight(pb)
        CVPixelBufferLockBaseAddress(pb, .readOnly)
        let grid = CVPixelBufferGetBaseAddress(pb).map {
            MacFrameGate.sampleBGRA(bytes: $0, width: w, height: h, bytesPerRow: CVPixelBufferGetBytesPerRow(pb))
        }
        CVPixelBufferUnlockBaseAddress(pb, .readOnly)
        guard let grid else { return }

        let ciImg = CIImage(cvPixelBuffer: pb)
        guard let cgImg = ciContext.createCGImage(ciImg, from: ciImg.extent) else { return }

        cond.lock()
        let bounds = displayBounds
        let changed = gate.feed(grid, bounds: bounds)
        latestImage = cgImg
        if let changed {
            latestSeq &+= 1
            latestChangedRect = changed
            changeHistory.append(MacFrameChangeEntry(seq: latestSeq, rect: changed))
            if changeHistory.count > 64 {
                changeHistory.removeFirst(changeHistory.count - 64)
            }
        } else if latestSeq == 0 {
            latestSeq = 1
            latestChangedRect = bounds
        }
        cond.broadcast()
        cond.unlock()
    }

    func latestSnapshot(for region: CGRect?) -> (image: CGImage, rect: CGRect, seq: UInt64, changedRect: CGRect?)? {
        guard ensureStarted() else { return nil }
        cond.lock()
        lastAccessAt = Date()
        guard let full = latestImage else {
            cond.unlock()
            return nil
        }
        let bounds = displayBounds
        let seq = latestSeq
        let changed = latestChangedRect
        cond.unlock()

        guard let region else {
            return (full, bounds, seq, changed)
        }
        // Only serve from main-display SCStream when region lies inside the captured display.
        guard bounds.insetBy(dx: -1, dy: -1).contains(region) else { return nil }
        let scaleX = CGFloat(full.width) / max(1, bounds.width)
        let scaleY = CGFloat(full.height) / max(1, bounds.height)
        let pxRect = CGRect(
            x: max(0, ((region.minX - bounds.minX) * scaleX).rounded(.down)),
            y: max(0, ((region.minY - bounds.minY) * scaleY).rounded(.down)),
            width: max(1, (region.width * scaleX).rounded()),
            height: max(1, (region.height * scaleY).rounded())
        ).intersection(CGRect(x: 0, y: 0, width: full.width, height: full.height))
        guard !pxRect.isEmpty, let cropped = full.cropping(to: pxRect) else { return nil }
        return (cropped, region, seq, changed)
    }

    func waitForChange(afterSeq: UInt64, region: CGRect?, timeoutMs: Int, minSettleMs: Int) -> (changed: Bool, waitedMs: Int, seq: UInt64, changedRect: CGRect?) {
        let started = Date()
        guard ensureStarted() else {
            return (false, 0, currentSeq(), nil)
        }
        let deadline = started.addingTimeInterval(Double(max(10, timeoutMs)) / 1000.0)
        cond.lock()
        lastAccessAt = Date()
        var matchedRect: CGRect? = nil
        var matchedSeq: UInt64 = latestSeq
        while true {
            if let hit = changeHistory.last(where: { entry in
                entry.seq > afterSeq && (region == nil || entry.rect.intersects(region!))
            }) {
                matchedRect = hit.rect
                matchedSeq = hit.seq
                break
            }
            if Date() >= deadline || !running { break }
            cond.wait(until: deadline)
        }
        let finalSeq = latestSeq
        cond.unlock()

        if matchedRect != nil && minSettleMs > 0 {
            usleep(useconds_t(minSettleMs * 1000))
        }
        let waited = Int((Date().timeIntervalSince(started) * 1000).rounded())
        return (matchedRect != nil, waited, matchedRect != nil ? matchedSeq : finalSeq, matchedRect)
    }

    func didRegionChange(sinceSeq: UInt64, region: CGRect) -> (changed: Bool, latestSeq: UInt64) {
        cond.lock()
        defer { cond.unlock() }
        lastAccessAt = Date()
        if !running || latestSeq == 0 {
            return (true, latestSeq)
        }
        if let oldest = changeHistory.first, sinceSeq < oldest.seq && latestSeq > sinceSeq {
            return (true, latestSeq)
        }
        let hit = changeHistory.contains { $0.seq > sinceSeq && $0.rect.intersects(region) }
        return (hit, latestSeq)
    }
}

private func resizeCGImage(_ image: CGImage, maxEdge: Int) -> CGImage {
    guard maxEdge > 0 else { return image }
    let w = image.width
    let h = image.height
    let longest = max(w, h)
    guard longest > maxEdge else { return image }
    let scale = Double(maxEdge) / Double(longest)
    let nw = max(1, Int((Double(w) * scale).rounded()))
    let nh = max(1, Int((Double(h) * scale).rounded()))
    let cs = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
    guard let ctx = CGContext(
        data: nil,
        width: nw,
        height: nh,
        bitsPerComponent: 8,
        bytesPerRow: 0,
        space: cs,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    )
    else { return image }
    ctx.interpolationQuality = .high
    ctx.draw(image, in: CGRect(x: 0, y: 0, width: nw, height: nh))
    return ctx.makeImage() ?? image
}

private func encodeCGImage(_ image: CGImage, format: String, quality: Double) -> Data? {
    let data = NSMutableData()
    let uti: CFString = (format == "jpeg" ? UTType.jpeg.identifier : UTType.png.identifier) as CFString
    guard let dest = CGImageDestinationCreateWithData(data, uti, 1, nil) else { return nil }
    let props: CFDictionary? = format == "jpeg"
        ? ([kCGImageDestinationLossyCompressionQuality: max(0.1, min(1.0, quality))] as CFDictionary)
        : nil
    CGImageDestinationAddImage(dest, image, props)
    return CGImageDestinationFinalize(dest) ? (data as Data) : nil
}

private func captureMemoryCGImage(region: CGRect?) -> (image: CGImage, rect: CGRect, seq: UInt64, changedRect: CGRect?, source: String)? {
    if #available(macOS 12.3, *), let snap = MacMemoryCaptureManager.shared.latestSnapshot(for: region) {
        return (snap.image, snap.rect, snap.seq, snap.changedRect, "scstream")
    }
    let rect = region ?? CGDisplayBounds(CGMainDisplayID())
    if let cg = CGWindowListCreateImage(rect, .optionOnScreenOnly, kCGNullWindowID, [.bestResolution]) {
        return (cg, rect, 0, nil, "cgimage")
    }
    return nil
}

private func pngSize(_ path: String) throws -> (Int, Int) {
    guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil),
          let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
          let width = props[kCGImagePropertyPixelWidth] as? Int,
          let height = props[kCGImagePropertyPixelHeight] as? Int
    else { throw fail("capture_failed", "Capture finished but the image could not be read.") }
    return (width, height)
}

private func capture(_ a: Args) throws -> Object {
    let started = Date()
    guard let path = str(a, "path"), !path.isEmpty else { throw fail("invalid_arguments", "path is required") }
    if !CGPreflightScreenCaptureAccess() {
        _ = CGRequestScreenCaptureAccess()
        if !CGPreflightScreenCaptureAccess() {
            throw fail("permission_required", "Screen Recording permission is required. Enable Larry Agent in System Settings → Privacy & Security → Screen & System Audio Recording, then retry.")
        }
    }
    var requestedRect: CGRect? = nil
    if let region = a["region"] as? [NSNumber], region.count == 4 {
        let values = region.map { $0.doubleValue }
        requestedRect = CGRect(x: values[0], y: values[1], width: values[2], height: values[3])
    }
    let ext = URL(fileURLWithPath: path).pathExtension.lowercased()
    let format = (str(a, "format")?.lowercased()) ?? ((ext == "jpg" || ext == "jpeg") ? "jpeg" : "png")
    let maxEdge = Int(num(a, "max_edge") ?? 0)
    let quality = num(a, "quality") ?? 0.75

    if let mem = captureMemoryCGImage(region: requestedRect) {
        let sourceW = mem.image.width
        let sourceH = mem.image.height
        let outImg = maxEdge > 0 ? resizeCGImage(mem.image, maxEdge: maxEdge) : mem.image
        if let encoded = encodeCGImage(outImg, format: format, quality: quality) {
            do {
                try encoded.write(to: URL(fileURLWithPath: path), options: .atomic)
                var res: Object = [
                    "path": path,
                    "width": outImg.width,
                    "height": outImg.height,
                    "source_width": sourceW,
                    "source_height": sourceH,
                    "rect": rectObject(mem.rect),
                    "bytes": encoded.count,
                    "format": format,
                    "frame_seq": Int(mem.seq),
                    "capture_ms": Int((Date().timeIntervalSince(started) * 1000).rounded()),
                    "source": mem.source,
                ]
                if let cr = mem.changedRect { res["changed_rect"] = rectObject(cr) }
                return res
            } catch {
                // Fall through to legacy screencapture fallback if atomic write failed.
            }
        }
    }

    var arguments = ["-x"]
    let rect: CGRect
    if let r = requestedRect {
        rect = r
        arguments.append("-R\(Int(r.minX.rounded())),\(Int(r.minY.rounded())),\(Int(r.width.rounded())),\(Int(r.height.rounded()))")
    } else {
        rect = CGDisplayBounds(CGMainDisplayID())
        arguments.append("-m")
    }
    if format == "jpeg" {
        arguments.append("-t")
        arguments.append("jpg")
    }
    arguments.append(path)

    let process = Process()
    process.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
    process.arguments = arguments
    let stderr = Pipe()
    process.standardOutput = FileHandle.nullDevice
    process.standardError = stderr
    do {
        try process.run()
    } catch {
        throw fail("capture_failed", "Could not launch screencapture: \(error.localizedDescription)")
    }
    process.waitUntilExit()
    if process.terminationStatus != 0 {
        let message = String(data: stderr.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8)?
            .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        throw fail("capture_failed", message.isEmpty ? "screencapture exited with status \(process.terminationStatus)." : message)
    }
    let (width, height) = try pngSize(path)
    let fileBytes = (try? FileManager.default.attributesOfItem(atPath: path)[.size] as? Int) ?? 0
    return [
        "path": path,
        "width": width,
        "height": height,
        "rect": rectObject(rect),
        "bytes": fileBytes,
        "format": format,
        "frame_seq": 0,
        "capture_ms": Int((Date().timeIntervalSince(started) * 1000).rounded()),
        "source": "screencapture",
    ]
}

private func captureBase64(_ a: Args) throws -> Object {
    let started = Date()
    if !CGPreflightScreenCaptureAccess() {
        _ = CGRequestScreenCaptureAccess()
        if !CGPreflightScreenCaptureAccess() {
            throw fail("permission_required", "Screen Recording permission is required. Enable Larry Agent in System Settings → Privacy & Security → Screen & System Audio Recording, then retry.")
        }
    }
    var requestedRect: CGRect? = nil
    if let region = a["region"] as? [NSNumber], region.count == 4 {
        let values = region.map { $0.doubleValue }
        requestedRect = CGRect(x: values[0], y: values[1], width: values[2], height: values[3])
    }
    let rawFmt = str(a, "format")?.lowercased() ?? "jpeg"
    let format = rawFmt == "jpg" ? "jpeg" : rawFmt
    let maxEdge = Int(num(a, "max_edge") ?? 1280)
    let quality = num(a, "quality") ?? 0.75

    guard let mem = captureMemoryCGImage(region: requestedRect) else {
        throw fail("capture_failed", "Could not capture screen image into memory.")
    }
    let sourceW = mem.image.width
    let sourceH = mem.image.height
    let outImg = maxEdge > 0 ? resizeCGImage(mem.image, maxEdge: maxEdge) : mem.image
    guard let encoded = encodeCGImage(outImg, format: format, quality: quality) else {
        throw fail("capture_failed", "Could not encode captured image.")
    }
    return [
        "base64": encoded.base64EncodedString(),
        "mime_type": format == "png" ? "image/png" : "image/jpeg",
        "width": outImg.width,
        "height": outImg.height,
        "source_width": sourceW,
        "source_height": sourceH,
        "rect": rectObject(mem.rect),
        "bytes": encoded.count,
        "format": format,
        "frame_seq": Int(mem.seq),
        "capture_ms": Int((Date().timeIntervalSince(started) * 1000).rounded()),
        "source": mem.source,
    ]
}

private func runVisionOcr(image: CGImage, wantedLanguages: [String]) throws -> (lines: [Object], language: String) {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = true
    let supported = (try? request.supportedRecognitionLanguages()) ?? []
    let languages = wantedLanguages.filter { supported.isEmpty || supported.contains($0) }
    if !languages.isEmpty { request.recognitionLanguages = languages }

    do {
        try VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
    } catch {
        throw fail("ocr_failed", "OCR failed: \(error.localizedDescription)")
    }

    let width = Double(image.width)
    let height = Double(image.height)
    var lines: [Object] = []
    for observation in request.results ?? [] {
        guard let candidate = observation.topCandidates(1).first else { continue }
        let text = candidate.string
        var line = box(text, observation.boundingBox, imageWidth: width, imageHeight: height)
        var words: [Object] = []
        text.enumerateSubstrings(in: text.startIndex..<text.endIndex, options: .byWords) { word, range, _, _ in
            guard let word, let rect = try? candidate.boundingBox(for: range) else { return }
            words.append(box(word, rect.boundingBox, imageWidth: width, imageHeight: height))
        }
        if !words.isEmpty { line["words"] = words }
        lines.append(line)
    }
    return (lines, languages.first ?? "")
}

private func ocrRegion(_ a: Args) throws -> Object {
    if !CGPreflightScreenCaptureAccess() {
        _ = CGRequestScreenCaptureAccess()
        if !CGPreflightScreenCaptureAccess() {
            throw fail("permission_required", "Screen Recording permission is required.")
        }
    }
    let started = Date()
    var requestedRect: CGRect? = nil
    if let region = a["region"] as? [NSNumber], region.count == 4 {
        let values = region.map { $0.doubleValue }
        requestedRect = CGRect(x: values[0], y: values[1], width: values[2], height: values[3])
    }
    guard let mem = captureMemoryCGImage(region: requestedRect) else {
        throw fail("capture_failed", "Could not capture screen into memory for OCR.")
    }
    let captureMs = Int((Date().timeIntervalSince(started) * 1000).rounded())
    let ocrStart = Date()
    let wanted = (a["languages"] as? [String]) ?? []
    let (lines, langUsed) = try runVisionOcr(image: mem.image, wantedLanguages: wanted)
    let ocrMs = Int((Date().timeIntervalSince(ocrStart) * 1000).rounded())
    return [
        "width": mem.image.width,
        "height": mem.image.height,
        "rect": rectObject(mem.rect),
        "language": langUsed,
        "lines": lines,
        "frame_seq": Int(mem.seq),
        "capture_ms": captureMs,
        "ocr_ms": ocrMs,
        "source": mem.source,
    ]
}

private func screenWaitChange(_ a: Args) -> Object {
    let afterSeq = UInt64(max(0, Int(num(a, "after_seq") ?? 0)))
    let timeoutMs = max(20, min(10_000, Int(num(a, "timeout_ms") ?? 500)))
    let minSettleMs = max(0, min(500, Int(num(a, "min_settle_ms") ?? 35)))
    var regionRect: CGRect? = nil
    if let region = a["region"] as? [NSNumber], region.count == 4 {
        let v = region.map { $0.doubleValue }
        if v[2] > 0 && v[3] > 0 { regionRect = CGRect(x: v[0], y: v[1], width: v[2], height: v[3]) }
    }
    if #available(macOS 12.3, *) {
        let effectiveAfter = afterSeq > 0 ? afterSeq : MacMemoryCaptureManager.shared.currentSeq()
        let res = MacMemoryCaptureManager.shared.waitForChange(
            afterSeq: effectiveAfter,
            region: regionRect,
            timeoutMs: timeoutMs,
            minSettleMs: minSettleMs
        )
        var out: Object = [
            "changed": res.changed,
            "waited_ms": res.waitedMs,
            "frame_seq": Int(res.seq),
        ]
        if let cr = res.changedRect { out["changed_rect"] = rectObject(cr) }
        return out
    }
    usleep(useconds_t(min(timeoutMs, 150) * 1000))
    return ["changed": false, "waited_ms": min(timeoutMs, 150), "frame_seq": 0]
}

private func screenDiffRegion(_ a: Args) -> Object {
    let sinceSeq = UInt64(max(0, Int(num(a, "since_seq") ?? 0)))
    guard let region = a["region"] as? [NSNumber], region.count == 4 else {
        return ["changed": true, "latest_seq": 0]
    }
    let v = region.map { $0.doubleValue }
    let rect = CGRect(x: v[0], y: v[1], width: v[2], height: v[3])
    if #available(macOS 12.3, *) {
        let res = MacMemoryCaptureManager.shared.didRegionChange(sinceSeq: sinceSeq, region: rect)
        return ["changed": res.changed, "latest_seq": Int(res.latestSeq)]
    }
    return ["changed": true, "latest_seq": 0]
}

private func screenFrameSeq() -> Object {
    if #available(macOS 12.3, *) {
        _ = MacMemoryCaptureManager.shared.ensureStarted(waitFirstSeconds: 0.4)
        return ["frame_seq": Int(MacMemoryCaptureManager.shared.currentSeq())]
    }
    return ["frame_seq": 0]
}

private func box(_ text: String, _ rect: CGRect, imageWidth: Double, imageHeight: Double) -> Object {
    let x = Double(rect.minX) * imageWidth
    let y = (1 - Double(rect.maxY)) * imageHeight
    return [
        "text": text,
        "x": r1(x),
        "y": r1(y),
        "width": r1(Double(rect.width) * imageWidth),
        "height": r1(Double(rect.height) * imageHeight),
    ]
}

private func ocr(_ a: Args) throws -> Object {
    guard let path = str(a, "path"),
          let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil),
          let image = CGImageSourceCreateImageAtIndex(source, 0, nil)
    else { throw fail("not_found", "Image not found or unreadable: \(str(a, "path") ?? "")") }

    let wanted = (a["languages"] as? [String]) ?? []
    let (lines, langUsed) = try runVisionOcr(image: image, wantedLanguages: wanted)
    return ["width": image.width, "height": image.height, "language": langUsed, "lines": lines]
}

private func dispatch(_ cmd: String, _ a: Args) throws -> Object {
    switch cmd {
    case "ping":
        return ["version": helperVersion, "platform": "macos", "pid": Int(getpid())]
    case "system.info":
        return systemInfo()
    case "permissions.request":
        return permissions(prompt: true)
    case "screens":
        return ["screens": screens()]
    case "mouse.position":
        return pointObject(cursor())
    case "input.activity":
        return inputActivity()
    case "input.sequence":
        return try runSequence(a)
    case "input.hover":
        return try inputHover(a)
    case "input.click_at":
        return try inputClickAt(a)
    case "input.drag_path":
        return try inputDragPath(a)
    case "input.scroll_at":
        return try inputScrollAt(a)
    case "input.button_at":
        return try inputButtonAt(a)
    case "key.char_vk":
        return ["vk": NSNull()]
    case "ui.find_app":
        return ["app": nullable(findApp(a["target"]))]
    case "ui.windows":
        return ["windows": appWindows(Int(num(a, "pid") ?? 0))]
    case "ui.find":
        return try uiFind(a)
    case "ui.snapshot":
        return try uiSnapshot(a)
    case "ui.act_ref":
        return try uiActRef(a)
    case "ui.batch_state":
        return try batchDesktopState(a)
    case "ui.prepare_password":
        return try preparePasswordField(a)
    case "ui.fill_password":
        return fillPasswordField(a)
    case "ui.discard_password":
        if let token = str(a, "token") { _ = removePasswordField(token) }
        return [:]
    case "ui.dock":
        return try dock(str(a, "name"))
    case "ui.menubar":
        return try menubar(str(a, "menu"))
    case "ui.hit_test":
        return try hitTest(x: num(a, "x") ?? 0, y: num(a, "y") ?? 0)
    case "screen.capture":
        return try capture(a)
    case "screen.capture_b64":
        return try captureBase64(a)
    case "screen.ocr":
        return try ocr(a)
    case "screen.ocr_region":
        return try ocrRegion(a)
    case "screen.wait_change":
        return screenWaitChange(a)
    case "screen.diff_region":
        return screenDiffRegion(a)
    case "screen.frame_seq":
        return screenFrameSeq()
    default:
        throw fail("unknown_command", "Unknown command: \(cmd)")
    }
}

private func responseObject(_ line: String) -> Object {
    var id: Any = NSNull()
    do {
        guard let data = line.data(using: .utf8),
              let request = try JSONSerialization.jsonObject(with: data) as? [String: Any]
        else { throw fail("invalid_request", "Request must be a JSON object.") }
        id = request["id"] ?? NSNull()
        let result = try dispatch(request["cmd"] as? String ?? "", request["args"] as? Args ?? [:])
        return ["id": id, "ok": true, "result": result]
    } catch let error as HelperError {
        return ["id": id, "ok": false, "code": error.code, "error": error.message]
    } catch {
        return ["id": id, "ok": false, "code": "native_error", "error": error.localizedDescription]
    }
}

private func responseJSON(_ line: String) -> String {
    encodeObject(responseObject(line))
}

private func handleLine(_ line: String) {
    emit(responseObject(line))
}

@_cdecl("jb_computer_use_dispatch")
public func jbComputerUseDispatch(_ request: UnsafePointer<CChar>) -> UnsafeMutablePointer<CChar>? {
    strdup(responseJSON(String(cString: request)))
}

public func runHelperLoop() {
    let app = NSApplication.shared
    app.setActivationPolicy(.prohibited)
    emit(["ready": true, "version": helperVersion, "pid": Int(getpid())])

    let reader = Thread {
        while let line = readLine(strippingNewline: true) {
            let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
            if trimmed.isEmpty { continue }
            let done = DispatchSemaphore(value: 0)
            DispatchQueue.main.async {
                handleLine(trimmed)
                done.signal()
            }
            done.wait()
        }
        exit(0)
    }
    reader.start()
    RunLoop.main.run()
}
