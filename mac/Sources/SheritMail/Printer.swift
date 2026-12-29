import AppKit
import WebKit

/// Print. WKWebView ignores the page's window.print(), so the page hands its print document here (one
/// message or a conversation, the mails in it already cleaned by the page); this loads it in a web view of its own with JavaScript
/// off, then shows the Mac's print panel as a sheet on the app's window.
///
/// WKWebView's print operation draws blank pages unless it is run modally for a window and its view is given a frame (developer
/// reports, Apple Developer Forums threads 78354 and 705138), so both are done. `saveTo` prints to a PDF file with no panel, for
/// mac/test/printtest.swift, which compiles this same file.
final class HTMLPrinter: NSObject, WKNavigationDelegate {
    private static var live: [ObjectIdentifier: HTMLPrinter] = [:]   // each kept until its print ends
    private var view: WKWebView?
    private var loaded = false
    private let html: String, base: URL, title: String, saveTo: URL?
    private weak var window: NSWindow?
    private var done: ((Bool) -> Void)?

    init(html: String, base: URL, title: String, window: NSWindow?, saveTo: URL? = nil, done: ((Bool) -> Void)? = nil) {
        self.html = html; self.base = base; self.title = title; self.window = window; self.saveTo = saveTo; self.done = done
    }

    func start() {
        let cfg = WKWebViewConfiguration()
        cfg.websiteDataStore = .default()   // the hub's session cookie: the mails' pictures come from the hub
        cfg.defaultWebpagePreferences.allowsContentJavaScript = false
        let v = WKWebView(frame: NSRect(x: 0, y: 0, width: 800, height: 1000), configuration: cfg)
        v.navigationDelegate = self
        view = v
        HTMLPrinter.live[ObjectIdentifier(self)] = self
        v.loadHTMLString(html, baseURL: base)
    }

    // The document itself loads; nothing in it is followed.
    func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        decisionHandler(loaded || a.targetFrame?.isMainFrame != true ? .cancel : .allow)
    }
    func webView(_ w: WKWebView, didFinish _: WKNavigation!) { if !loaded { loaded = true; run() } }
    func webView(_ w: WKWebView, didFail _: WKNavigation!, withError _: Error) { if !loaded { finish(false) } }
    func webView(_ w: WKWebView, didFailProvisionalNavigation _: WKNavigation!, withError _: Error) { if !loaded { finish(false) } }

    private func run() {
        guard let v = view else { return finish(false) }
        let info = (NSPrintInfo.shared.copy() as? NSPrintInfo) ?? NSPrintInfo()
        info.horizontalPagination = .fit
        info.verticalPagination = .automatic
        info.isHorizontallyCentered = false
        info.isVerticallyCentered = false
        if let to = saveTo {
            info.jobDisposition = .save
            info.dictionary()[NSPrintInfo.AttributeKey.jobSavingURL] = to
        }
        let op = v.printOperation(with: info)
        op.jobTitle = title
        op.showsPrintPanel = saveTo == nil
        op.showsProgressPanel = saveTo == nil
        op.view?.frame = NSRect(x: 0, y: 0, width: info.paperSize.width, height: info.paperSize.height)
        if let w = window {
            op.runModal(for: w, delegate: self, didRun: #selector(printOperationDidRun(_:success:contextInfo:)), contextInfo: nil)
        } else {
            finish(op.run())
        }
    }

    @objc private func printOperationDidRun(_ op: NSPrintOperation, success: Bool, contextInfo: UnsafeMutableRawPointer?) { finish(success) }

    private func finish(_ ok: Bool) {
        view?.navigationDelegate = nil
        view = nil
        let d = done; done = nil
        HTMLPrinter.live[ObjectIdentifier(self)] = nil
        d?(ok)
    }
}
