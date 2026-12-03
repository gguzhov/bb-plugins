import AppKit
import SwiftUI

/// Settings kept between launches. Test runs (demo, file, dry-run, render, selftest)
/// use a separate suite, so they never change the installed copy's settings.
enum Prefs {
    nonisolated(unsafe) static var store: UserDefaults = UserDefaults(suiteName: "app.gguzhov.bb-touchbar") ?? .standard
    static let testSuite = "app.gguzhov.bb-touchbar.test"

    static func useTestStore() {
        UserDefaults.standard.removePersistentDomain(forName: testSuite)
        store = UserDefaults(suiteName: testSuite) ?? .standard
    }

    static var bannersOn: Bool {
        get { store.object(forKey: "bannersOn") as? Bool ?? true }
        set { store.set(newValue, forKey: "bannersOn") }
    }
    static var soundOn: Bool {
        get { store.object(forKey: "soundOn") as? Bool ?? false }
        set { store.set(newValue, forKey: "soundOn") }
    }
    static var completionSound: String {
        get { store.string(forKey: "completionSound") ?? Sounds.defaultName }
        set { store.set(newValue, forKey: "completionSound") }
    }
    /// Keep the strip off the menu bar icons (off: symmetric strip, right wing always drawn).
    static var keepIcons: Bool {
        get { store.object(forKey: "keepIcons") as? Bool ?? false }
        set { store.set(newValue, forKey: "keepIcons") }
    }
    /// Pinning a thread to the strip is gone: an old saved value is ignored and removed.
    static let legacyStripThreadKey = "stripThreadId"
    static func forgetStripThread() {
        if store.object(forKey: legacyStripThreadKey) != nil {
            store.removeObject(forKey: legacyStripThreadKey)
            Log.write("старое закрепление треда в полоске удалено из настроек")
        }
    }
}

enum EventKind: String, CaseIterable {
    case done, waiting, error
    case projectDone = "project-done"

    init?(_ s: CardState) {
        switch s {
        case .done: self = .done
        case .waiting: self = .waiting
        case .error: self = .error
        default: return nil
        }
    }

    var state: CardState {
        switch self {
        case .done, .projectDone: return .done
        case .waiting: return .waiting
        case .error: return .error
        }
    }

    var title: String {
        switch self {
        case .done: return L("Готово", "Done")
        case .projectDone: return L("Проект завершён", "Project complete")
        case .waiting: return L("Нужен ответ", "Needs your answer")
        case .error: return L("Ошибка", "Error")
        }
    }

    var mood: Mood {
        switch self {
        case .done, .projectDone: return .happy
        case .waiting: return .asking
        case .error: return .upset
        }
    }

}

struct NoteEvent: Identifiable, Equatable {
    let id = UUID()
    let kind: EventKind
    let card: SnapshotCard

    var line1: String { "\(kind.title) · \(card.project)" }
    var isProjectCompletion: Bool { kind == .projectDone }
    var countText: String { "\(card.done)/\(card.total)" }
    /// Thread title; for "needs an answer" and "error" the plan note when there is one.
    var line2: String {
        if kind != .done, let n = card.note?.trimmingCharacters(in: .whitespacesAndNewlines), !n.isEmpty { return n }
        return card.title
    }
}

/// Compares neighbouring snapshots by threadId. No events on the first snapshot,
/// none while a state stays the same, none for a thread that vanished or just appeared.
struct EventDetector {
    private(set) var last: [String: CardState]?

    mutating func feed(_ cards: [SnapshotCard]) -> [NoteEvent] {
        defer {
            var m: [String: CardState] = [:]
            for c in cards where m[c.threadId] == nil { m[c.threadId] = c.state }
            last = m
        }
        guard let prev = last else { return [] }
        return cards.compactMap { c in
            guard let p = prev[c.threadId], p != c.state, let k = EventKind(c.state) else { return nil }
            return NoteEvent(kind: k, card: c)
        }
    }
}

/// A project can finish only if every observed open plan was seen completing.
/// Dropped cards and failed polls are not evidence of completion.
struct ProjectCompletionDetector {
    private var outstanding: [String: Set<String>] = [:]

    mutating func feed(_ projects: [ProjectProgress]) -> [NoteEvent] {
        var events: [NoteEvent] = []
        let present = Set(projects.map(\.id))
        outstanding = outstanding.filter { present.contains($0.key) }
        for project in projects {
            if project.active || !project.unfinished.isEmpty || outstanding[project.id] != nil {
                var pending = outstanding[project.id, default: []]
                pending.formUnion(project.unfinished)
                pending.subtract(project.finished)
                if !project.active && pending.isEmpty && project.total > 0 && project.done == project.total,
                   let threadId = project.finished.first {
                    outstanding.removeValue(forKey: project.id)
                    events.append(NoteEvent(kind: .projectDone, card: SnapshotCard(
                        threadId: threadId, project: project.name, title: project.name, planTitle: "",
                        done: project.done, total: project.total, remaining: 0, current: nil,
                        state: .done, workMs: 0, runningSince: nil, updatedAt: 0)))
                } else {
                    outstanding[project.id] = pending
                }
            }
        }
        return events
    }
}

/// Up to three ordinary messages. Project completions stay queued until shown.
struct BannerQueue {
    static let limit = 3
    private(set) var items: [NoteEvent] = []
    var current: NoteEvent? { items.first }

    /// Returns the dropped events.
    @discardableResult
    mutating func push(_ e: NoteEvent) -> [NoteEvent] {
        items.append(e)
        var dropped: [NoteEvent] = []
        while items.filter({ !$0.isProjectCompletion }).count > Self.limit,
              let index = items.firstIndex(where: { !$0.isProjectCompletion }) {
            dropped.append(items.remove(at: index))
        }
        return dropped
    }

    mutating func popCurrent() { if !items.isEmpty { items.removeFirst() } }
    mutating func clear() { items.removeAll() }
    mutating func keepCompletions() { items.removeAll { !$0.isProjectCompletion } }
}

/// The message grows from the collapsed strip: same right edge (never over the menu bar
/// icons), at least 360 pt wide, extends to the left.
enum BannerMath {
    static let minWidth: CGFloat = 360
    static let height: CGFloat = 56
    static let seconds: Double = 5
    static let radius: CGFloat = 16

    static func width(_ L: Layout) -> CGFloat { max(minWidth, L.collapsedWidth) }
    /// Icons not protected: centred under the strip. Protected: same right edge as the strip.
    static func maxX(_ L: Layout) -> CGFloat { L.keepIcons ? L.collapsedMinX + L.collapsedWidth : L.notchCenterX + width(L) / 2 }
    static func minX(_ L: Layout) -> CGFloat { maxX(L) - width(L) }
    static func totalHeight(_ L: Layout) -> CGFloat { L.notchH + height }
}

/// The card under the strip: mascot (or robot), "Готово · project", second line, "6/6 · 46 мин", close.
struct BannerContent: View {
    @ObservedObject var model: AppModel
    let event: NoteEvent
    let width: CGFloat
    var height: CGFloat = BannerMath.height

    var body: some View {
        let c = event.card
        HStack(spacing: 10) {
            // done/waiting/error faces do not move: drawn once.
            MascotFace(mood: event.kind.mood, size: 32, t: 0.5)
            VStack(alignment: .leading, spacing: 3) {
                (Text(event.kind.title).foregroundColor(event.kind.mood.accent)
                 + Text(event.isProjectCompletion ? "" : " · \(c.project)").foregroundColor(.white))
                    .font(.system(size: 13, weight: .semibold))
                Text(event.line2)
                    .font(.system(size: 11))
                    .foregroundColor(Palette.secondary)
            }
            .lineLimit(1)
            .truncationMode(.tail)
            .frame(maxWidth: .infinity, alignment: .leading)
            Text(event.isProjectCompletion ? event.countText : "\(event.countText) · \(model.timeText(c))")
                .font(.system(size: event.isProjectCompletion ? 16 : 11,
                              weight: event.isProjectCompletion ? .semibold : .medium).monospacedDigit())
                .accessibilityLabel(event.isProjectCompletion
                    ? L("Выполнено \(c.done) из \(c.total)", "Completed \(c.done) of \(c.total)") : event.countText)
                .foregroundColor(.white)
                .lineLimit(1)
                .fixedSize()
            Button(action: { model.bannerClose() }) {
                Image(systemName: "xmark")
                    .font(.system(size: 8, weight: .bold))
                    .foregroundColor(Palette.secondary)
                    .frame(width: 18, height: 18)
                    .background(Circle().fill(Color.white.opacity(0.1)))
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .help("Закрыть сообщение")
        }
        .padding(.leading, 12)
        .padding(.trailing, 10)
        .frame(width: width, height: height, alignment: .leading)
        .background {
            if event.isProjectCompletion {
                CompletionConfetti(fixedTime: model.staticRender ? (model.frozenT ?? 0.6) : nil)
                    .id(event.id)
            }
        }
        .contentShape(Rectangle())
        .onTapGesture { model.bannerClick() }
        .help("Открыть тред в bb")
    }
}

/// Short, clipped celebration behind the banner content.
private struct CompletionConfetti: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var started = Date()
    @State private var animating = true
    let fixedTime: Double?

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 12, paused: !animating || reduceMotion || fixedTime != nil)) { tick in
            let elapsed = fixedTime ?? (reduceMotion ? 0.6 : tick.date.timeIntervalSince(started))
            Canvas { context, size in
                let colors: [Color] = [.green, .yellow, .cyan, .pink, .orange]
                for i in 0..<18 {
                    let right = i.isMultiple(of: 2)
                    let direction: Double = right ? 1 : -1
                    let x = size.width * (right ? 0.82 : 0.18) + direction * Double(5 + (i * 13) % 46) * elapsed
                    let y = size.height * 0.45 + Double((i * 17) % 38 - 19) * (0.5 + elapsed) + 10 * elapsed * elapsed
                    let width: CGFloat = i.isMultiple(of: 3) ? 5 : 3
                    context.fill(Path(roundedRect: CGRect(x: x, y: y, width: width, height: 2), cornerRadius: 0.7),
                                 with: .color(colors[i % colors.count].opacity(max(0, 0.62 - max(0, elapsed - 0.4) * 0.63))))
                }
            }
        }
        .clipped()
        .allowsHitTesting(false)
        .accessibilityHidden(true)
        .task {
            guard fixedTime == nil, !reduceMotion else { return }
            started = Date()
            try? await Task.sleep(nanoseconds: 1_500_000_000)
            animating = false
        }
    }
}

enum Sounds {
    static let defaultName = "Glass"
    private static let directory = URL(fileURLWithPath: "/System/Library/Sounds", isDirectory: true)
    private static let files: [String: URL] = {
        let urls = (try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) ?? []
        return Dictionary(urls.filter { $0.pathExtension.lowercased() == "aiff" }.map {
            ($0.deletingPathExtension().lastPathComponent, $0)
        }, uniquingKeysWith: { first, _ in first })
    }()
    static let names = files.keys.sorted()
    nonisolated(unsafe) private static var playing: NSSound?

    static func play(_ name: String) {
        let url = files[name] ?? files[defaultName]
        guard let url, let sound = NSSound(contentsOf: url, byReference: true) else { return }
        playing?.stop()
        playing = sound
        sound.play()
    }
}
