import CoreGraphics
import Foundation

struct CursorPortalPose {
  var x: CGFloat = 0
  var y: CGFloat = 0
  var scale: CGFloat = 1
  var rotation: CGFloat = 0
  var opacity: CGFloat = 1
}

struct CursorPortalFrame {
  let progress: CGFloat
  let opening: CGFloat
  let pose: CursorPortalPose
}

struct CursorPortalTrack {
  let seconds: TimeInterval
  let appearing: Bool
  let opensBy: CGFloat
  let closesFrom: CGFloat
  let closesBy: CGFloat
  let poses: [[CGFloat]]

  func frame(progress t: CGFloat, reducedMotion: Bool) -> CursorPortalFrame {
    if reducedMotion {
      return CursorPortalFrame(progress: t, opening: 0, pose: CursorPortalPose(opacity: appearing ? t : 1 - t))
    }
    let opening = CursorView.smoothstep(t / opensBy)
      * (1 - CursorView.smoothstep((t - closesFrom) / (closesBy - closesFrom)))
    return CursorPortalFrame(progress: t, opening: opening, pose: sample(t))
  }

  private func sample(_ t: CGFloat) -> CursorPortalPose {
    // Pose columns are time, x/y offsets, scale, rotation, and opacity.
    let index = poses.indices.dropFirst().first { t <= poses[$0][0] } ?? poses.count - 1
    let from = poses[index - 1]
    let to = poses[index]
    let prior = poses[max(0, index - 2)]
    let after = poses[min(poses.count - 1, index + 1)]
    let duration = to[0] - from[0]
    let p = (t - from[0]) / duration
    let eased = CursorView.smoothstep(p)
    let values = (1...5).map { column -> CGFloat in
      let value = from[column]
      let end = to[column]
      let startVelocity = index == 1 ? 0 : (end - prior[column]) * duration / (to[0] - prior[0])
      let endVelocity = index == poses.count - 1 ? 0 : (after[column] - value) * duration / (after[0] - from[0])
      let next = value + (end - value) * eased
        + p * (1 - p) * ((1 - p) * startVelocity - p * endVelocity)
      return max(min(value, end), min(max(value, end), next))
    }
    return CursorPortalPose(x: values[0], y: values[1], scale: values[2], rotation: values[3], opacity: values[4])
  }
}

struct CursorPortalAnimation {
  let track: CursorPortalTrack
  let start: TimeInterval
  let reducedMotion: Bool
  private let from: CGFloat
  private let to: CGFloat
  private let duration: TimeInterval

  init(track: CursorPortalTrack, start: TimeInterval, reducedMotion: Bool, from: CGFloat = 0, to: CGFloat = 1) {
    self.track = track
    self.start = start
    self.reducedMotion = reducedMotion
    self.from = from
    self.to = to
    duration = max(0.001, Double(abs(to - from)) * (reducedMotion ? cursorReducedMotionSeconds : track.seconds))
  }

  func isFinished(at time: TimeInterval) -> Bool {
    time >= start + duration
  }

  func frame(at time: TimeInterval) -> CursorPortalFrame {
    track.frame(progress: progress(at: time), reducedMotion: reducedMotion)
  }

  func reversed(at time: TimeInterval) -> CursorPortalAnimation {
    CursorPortalAnimation(track: track, start: time, reducedMotion: reducedMotion, from: progress(at: time), to: 0)
  }

  private func progress(at time: TimeInterval) -> CGFloat {
    let elapsed = CGFloat(max(0, min(1, (time - start) / duration)))
    return from + (to - from) * elapsed
  }
}
