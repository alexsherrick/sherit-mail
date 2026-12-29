// Checks the requests the Mac app's notification buttons send (mac/Sources/SheritMail/NotifyActions.swift, compiled in), against a
// local server: each button's route, method, cookie, origin and body, as the hub's /api/notify/act and /api/notify/reply read them;
// and the categories the buttons make. Prints one JSON object per check. hub/test/macnotify.py runs it.
//  swiftc NotifyActions.swift main.swift -o notifytest && ./notifytest http://127.0.0.1:PORT
import Foundation
import UserNotifications

let base = URL(string: CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "http://127.0.0.1:9")!
var out: [[String: Any]] = []
let cal = { var c = Calendar(identifier: .gregorian); c.timeZone = TimeZone(identifier: "America/Boise")!; return c }()
let now = ISO8601DateFormatter().date(from: "2026-12-28T21:30:00Z")!   // 14:30 in Boise
out.append(["check": "snooze", "until": NotifyActions.snoozeUntil(now: now, calendar: cal)])
out.append(["check": "clean", "a": NotifyActions.clean(["trash", "bogus", "trash", "reply", "done", "read"]), "b": NotifyActions.clean(nil), "c": NotifyActions.clean([])])
let cat = NotifyActions.category(["trash", "reply", "snooze"])
out.append(["check": "category", "id": cat.identifier, "actions": cat.actions.map { ["id": $0.identifier, "title": $0.title, "destructive": $0.options.contains(.destructive), "text": $0 is UNTextInputNotificationAction] }])
out.append(["check": "refused", "unknown": NotifyActions.request(base: base, cookie: "c", action: "nuke", account: "hub", thread: "t") == nil, "nothread": NotifyActions.request(base: base, cookie: "c", action: "done", account: "hub", thread: "") == nil, "emptyreply": NotifyActions.request(base: base, cookie: "c", action: "reply", account: "hub", thread: "t", text: "  ") == nil])
let sem = DispatchSemaphore(value: 0)
for (action, account, text) in [("trash", "hub", nil as String?), ("snooze", "me@gmail.example", nil), ("reply", "hub", " Thanks, see you then. ")] {
    let r = NotifyActions.request(base: base, cookie: "sess123", action: action, account: account, thread: "11111111-2222-3333-4444-555555555555", text: text, now: now)!
    URLSession.shared.dataTask(with: r) { data, resp, err in
        out.append(["check": "sent", "action": action, "status": (resp as? HTTPURLResponse)?.statusCode ?? 0, "echo": (data.flatMap { try? JSONSerialization.jsonObject(with: $0) }) ?? NSNull(), "error": err.map { "\($0)" } ?? ""])
        sem.signal()
    }.resume()
    _ = sem.wait(timeout: .now() + 10)
}
FileHandle.standardOutput.write(try! JSONSerialization.data(withJSONObject: out)); print("")
