import Foundation
import UserNotifications

/// Buttons on a mail notification: the user's own, in my order, from Settings → Notifications, which
/// the hub names in its feed (`acts`, at most three), the same buttons the Android app shows (Notify.kt BUTTONS). A button posts to
/// the hub's /api/notify/act, or /api/notify/reply for a typed reply, with this app's session cookie, as the Android app does.
/// mac/test/notify/main.swift compiles this file and checks the requests against a local server.
enum NotifyActions {
    static let labels: [String: String] = ["done": "Done", "read": "Mark read", "trash": "Trash", "quiet": "Stop these", "snooze": "Snooze", "reply": "Reply"]
    static let fallback = ["done", "read", "quiet"]   // a hub that names none: Android's old set

    /// The buttons to show, in order, known ones only, at most three.
    static func clean(_ acts: [String]?) -> [String] {
        var seen = Set<String>(), out: [String] = []
        for a in acts ?? fallback where labels[a] != nil && !seen.contains(a) { seen.insert(a); out.append(a) }
        return Array(out.prefix(3))
    }

    static func categoryId(_ acts: [String]) -> String { "mail:" + acts.joined(separator: ",") }

    static func category(_ acts: [String]) -> UNNotificationCategory {
        let actions: [UNNotificationAction] = acts.map { a in
            if a == "reply" {
                return UNTextInputNotificationAction(identifier: "reply", title: "Reply", options: [], textInputButtonTitle: "Send", textInputPlaceholder: "Reply")
            }
            return UNNotificationAction(identifier: a, title: labels[a] ?? a, options: a == "trash" ? [.destructive] : [])
        }
        return UNNotificationCategory(identifier: categoryId(acts), actions: actions, intentIdentifiers: [], options: [])
    }

    /// Snooze means until tomorrow at 8 in the morning, here (as on Android).
    static func snoozeUntil(now: Date = Date(), calendar: Calendar = .current) -> String {
        let tomorrow = calendar.date(byAdding: .day, value: 1, to: now)!
        let at = calendar.date(bySettingHour: 8, minute: 0, second: 0, of: tomorrow)!
        let f = ISO8601DateFormatter(); f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.string(from: at)
    }

    /// The request a button makes. Nil for an unknown button, a missing thread, or an empty reply.
    static func request(base: URL, cookie: String, action: String, account: String, thread: String, text: String? = nil, now: Date = Date()) -> URLRequest? {
        guard labels[action] != nil, !thread.isEmpty else { return nil }
        var body: [String: Any] = ["account": account, "thread": thread]
        let path: String
        if action == "reply" {
            let t = (text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            guard !t.isEmpty else { return nil }
            path = "api/notify/reply"
            body["text"] = t
            body["idempotency_key"] = UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()   // a retried request sends it once
        } else {
            path = "api/notify/act"
            body["action"] = action
            if action == "snooze" { body["until"] = snoozeUntil(now: now) }
        }
        var r = URLRequest(url: base.appendingPathComponent(path))
        r.httpMethod = "POST"
        r.timeoutInterval = action == "reply" ? 30 : 15
        r.setValue("application/json", forHTTPHeaderField: "Content-Type")
        r.setValue("mh=\(cookie)", forHTTPHeaderField: "Cookie")
        r.setValue(base.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/")), forHTTPHeaderField: "Origin")
        r.httpBody = try? JSONSerialization.data(withJSONObject: body)
        return r
    }

    static let doneWords: [String: String] = ["done": "Done", "read": "Marked read", "trash": "Trashed", "quiet": "Stopped these", "snooze": "Snoozed until tomorrow 8:00", "reply": "Reply sent"]
}
