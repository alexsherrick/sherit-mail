// Prints an HTML file through HTMLPrinter (mac/Sources/SheritMail/Printer.swift, the app's own print code, compiled in) to a PDF with
// no panel, then reads the PDF back: its page count and its text, for hub/test/printmac.py.
//  swiftc Printer.swift main.swift -o printtest && ./printtest doc.html out.pdf
import AppKit
import PDFKit

let args = CommandLine.arguments
guard args.count == 3, let html = try? String(contentsOfFile: args[1], encoding: .utf8) else { print("usage: printtest doc.html out.pdf"); exit(64) }
let out = URL(fileURLWithPath: args[2])
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let win = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 480, height: 320), styleMask: [.titled], backing: .buffered, defer: false)
win.orderOut(nil)
let printer = HTMLPrinter(html: html, base: URL(string: "https://mail.yourdomain.example")!, title: "printtest", window: win, saveTo: out) { ok in
    let d = PDFDocument(url: out)
    let pages = d?.pageCount ?? 0
    var inked = 0
    if let d = d { for i in 0..<pages { if let s = d.page(at: i)?.string, !s.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { inked += 1 } } }
    let payload: [String: Any] = ["ok": ok, "pages": pages, "pagesWithText": inked, "text": d?.string ?? ""]
    let j = try! JSONSerialization.data(withJSONObject: payload)
    FileHandle.standardOutput.write(j); print("")
    exit(ok && pages > 0 ? 0 : 1)
}
printer.start()
DispatchQueue.main.asyncAfter(deadline: .now() + 60) { print("{\"timeout\":true}"); exit(2) }
app.run()
