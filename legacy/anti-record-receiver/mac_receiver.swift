import AppKit
import Darwin
import Foundation

// 考题多模态助手 Mac 原生防录屏接收窗（监听 127.0.0.1:18766）
private let appVersion = "2.5"
private let defaultPort: UInt16 = 18766
private let maxBodyBytes = 1024 * 1024
private let historyLimit = 200

private let proxyHeaders: Set<String> = [
    "forwarded",
    "x-forwarded-for",
    "x-forwarded-host",
    "x-forwarded-proto",
    "cf-connecting-ip",
    "cf-ray",
]

private let allowedOriginRegex = try! NSRegularExpression(
    pattern: "^(?:chrome-extension://[a-p]{32}|extension://[a-p]{32}|moz-extension://[0-9a-f-]{36}|safari-web-extension://[0-9a-f-]{36})$",
    options: [.caseInsensitive]
)

// MARK: - 数据模型

private struct ExtensionStatusInfo {
    var autoRecognizeEnabled: Bool?
    var displayMode: String = ""
    var displayChannels: [String] = []
    var browser: String = ""
    var version: String = ""
    var updatedAt: Int64 = 0
}

private struct AnswerEntry {
    var seq: Int
    var status: String
    var answer: String
    var qtype: String
    var reason: String
    var question: String
    var label: String
    var model: String
    var timeText: String
    var requestId: String
}

// MARK: - 颜色与排版常量（与扩展与接收端 v2.5 视觉系统保持一致）

private enum Palette {
    static let canvas = NSColor(srgbRed: 0.067, green: 0.075, blue: 0.094, alpha: 1.0)      // #111318
    static let surface = NSColor(srgbRed: 0.090, green: 0.102, blue: 0.129, alpha: 1.0)     // #171a21
    static let elevated = NSColor(srgbRed: 0.122, green: 0.141, blue: 0.180, alpha: 1.0)    // #1f242e
    static let border = NSColor(srgbRed: 0.149, green: 0.169, blue: 0.212, alpha: 1.0)      // #262b36
    static let borderStrong = NSColor(srgbRed: 0.216, green: 0.247, blue: 0.314, alpha: 1.0)// #373f50
    static let textPrimary = NSColor(srgbRed: 0.945, green: 0.961, blue: 0.976, alpha: 1.0) // #f1f5f9
    static let textSecondary = NSColor(srgbRed: 0.659, green: 0.702, blue: 0.769, alpha: 1.0)// #a8b3c4
    static let textMuted = NSColor(srgbRed: 0.533, green: 0.580, blue: 0.659, alpha: 1.0)   // #8894a8
    static let accent = NSColor(srgbRed: 0.310, green: 0.431, blue: 0.969, alpha: 1.0)      // #4f6ef7
    static let accentText = NSColor(srgbRed: 0.780, green: 0.824, blue: 0.996, alpha: 1.0)  // #c7d2fe
    static let accentSoft = NSColor(srgbRed: 0.310, green: 0.431, blue: 0.969, alpha: 0.18)
    static let success = NSColor(srgbRed: 0.133, green: 0.773, blue: 0.369, alpha: 1.0)     // #22c55e
    static let successText = NSColor(srgbRed: 0.290, green: 0.871, blue: 0.502, alpha: 1.0) // #4ade80
    static let successSoft = NSColor(srgbRed: 0.133, green: 0.773, blue: 0.369, alpha: 0.14)
    static let warningText = NSColor(srgbRed: 0.984, green: 0.749, blue: 0.141, alpha: 1.0) // #fbbf24
    static let warningSoft = NSColor(srgbRed: 0.961, green: 0.620, blue: 0.043, alpha: 0.14)
    static let dangerText = NSColor(srgbRed: 0.973, green: 0.443, blue: 0.443, alpha: 1.0)  // #f87171
}

// MARK: - 接收状态管理（主线程读写）

private final class ReceiverStore {
    private var seqCounter = 0
    private var activeRequestId = ""
    private var activeStartedAt: Int64 = 0
    private var terminalRequests: [String] = []
    private var terminalSet: Set<String> = []

    var latest = AnswerEntry(
        seq: 0,
        status: "idle",
        answer: "等待识题",
        qtype: "已就绪",
        reason: "",
        question: "",
        label: "",
        model: "",
        timeText: "--:--:--",
        requestId: ""
    )
    var history: [AnswerEntry] = []
    var extensionStatus = ExtensionStatusInfo()
    var viewingHistorySeq: Int? = nil

    private let clockFormatter: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = "HH:mm:ss"
        return f
    }()

    func applyExtensionStatus(_ dict: [String: Any]) {
        if let autoVal = dict["autoRecognizeEnabled"] as? Bool {
            extensionStatus.autoRecognizeEnabled = autoVal
        }
        if let mode = dict["displayMode"] as? String, ["answer_only", "qa", ""].contains(mode) {
            extensionStatus.displayMode = mode
        }
        if let channels = dict["displayChannels"] as? [String] {
            extensionStatus.displayChannels = channels.filter { ["badge", "page", "bookmark"].contains($0) }
        }
        if let browser = dict["browser"] as? String {
            extensionStatus.browser = String(browser.trimmingCharacters(in: .whitespacesAndNewlines).prefix(40))
        }
        if let version = dict["version"] as? String {
            extensionStatus.version = String(version.trimmingCharacters(in: .whitespacesAndNewlines).prefix(24))
        }
        if let ts = dict["updatedAt"] as? NSNumber, ts.int64Value > 0 {
            extensionStatus.updatedAt = ts.int64Value
        } else {
            extensionStatus.updatedAt = Int64(Date().timeIntervalSince1970 * 1000)
        }
    }

    @discardableResult
    func publish(_ payload: [String: Any]) -> (seq: Int, accepted: Bool) {
        if let extDict = payload["extensionStatus"] as? [String: Any] {
            applyExtensionStatus(extDict)
        }

        let status = (payload["status"] as? String) ?? "done"
        let requestIdRaw = (payload["requestId"] as? String) ?? ""
        let requestId = requestIdRaw.count <= 128 ? requestIdRaw : ""
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
        let startedAtRaw = (payload["startedAt"] as? NSNumber)?.int64Value ?? 0
        let startedAt: Int64 = (startedAtRaw > 0 && startedAtRaw <= nowMs + 60_000) ? startedAtRaw : 0

        if !requestId.isEmpty && terminalSet.contains(requestId) {
            return (latest.seq, false)
        }

        let nowText = clockFormatter.string(from: Date())
        var answer = stringField(payload["answer"])
        var qtype = stringField(payload["qtype"])
        let reason = stringField(payload["reason"])
        let question = stringField(payload["question"])
        let label = stringField(payload["label"])
        let model = stringField(payload["model"])

        if status == "idle" {
            if !requestId.isEmpty {
                markTerminal(requestId)
            }
            if requestId.isEmpty || requestId != activeRequestId || latest.status != "loading" {
                return (latest.seq, false)
            }
            activeRequestId = ""
            answer = "等待识题"
            qtype = "已就绪"
        } else if status == "ping" {
            let isTest = (payload["testNotification"] as? Bool) == true
            if !isTest || latest.status == "loading" {
                return (latest.seq, false)
            }
        } else if !requestId.isEmpty && startedAt > 0 {
            if startedAt < activeStartedAt {
                return (latest.seq, false)
            }
            activeRequestId = requestId
            activeStartedAt = startedAt
        } else if status == "loading" || requestId.isEmpty || activeRequestId.isEmpty || latest.status != "loading" {
            activeRequestId = requestId
        } else if (status == "done" || status == "error") && requestId != activeRequestId {
            return (latest.seq, false)
        }

        let rawAnswer = answer.trimmingCharacters(in: .whitespacesAndNewlines)
        seqCounter += 1
        let entry = AnswerEntry(
            seq: seqCounter,
            status: status,
            answer: rawAnswer.isEmpty ? (status == "loading" ? "识题中…" : "等待识题") : answer,
            qtype: qtype,
            reason: reason,
            question: question,
            label: label,
            model: model,
            timeText: nowText,
            requestId: requestId
        )
        latest = entry
        if !requestId.isEmpty && (status == "done" || status == "error") {
            markTerminal(requestId)
            if activeRequestId == requestId {
                activeRequestId = ""
            }
        }
        let accepted = status == "done" && !rawAnswer.isEmpty && rawAnswer != "OK" && rawAnswer != "···"
        if accepted {
            history.insert(entry, at: 0)
            if history.count > historyLimit {
                history.removeLast(history.count - historyLimit)
            }
            // 新答案到达时自动回到最新视图
            viewingHistorySeq = nil
        }
        return (entry.seq, accepted)
    }

    func resetToIdle() {
        activeRequestId = ""
        activeStartedAt = 0
        viewingHistorySeq = nil
        seqCounter += 1
        latest = AnswerEntry(
            seq: seqCounter,
            status: "idle",
            answer: "等待识题",
            qtype: "已就绪",
            reason: "",
            question: "",
            label: "",
            model: "",
            timeText: "--:--:--",
            requestId: ""
        )
    }

    @discardableResult
    func clearHistory() -> Int {
        let cleared = history.count
        history.removeAll()
        resetToIdle()
        return cleared
    }

    func displayedEntry() -> (entry: AnswerEntry, historyIndex: Int?) {
        if let targetSeq = viewingHistorySeq, let idx = history.firstIndex(where: { $0.seq == targetSeq }) {
            return (history[idx], idx)
        }
        viewingHistorySeq = nil
        return (latest, nil)
    }

    private func markTerminal(_ id: String) {
        if terminalSet.contains(id) { return }
        terminalSet.insert(id)
        terminalRequests.append(id)
        if terminalRequests.count > historyLimit * 2 {
            let old = terminalRequests.removeFirst()
            terminalSet.remove(old)
        }
    }

    private func stringField(_ value: Any?) -> String {
        if let s = value as? String { return s }
        if let n = value as? NSNumber { return n.stringValue }
        return ""
    }
}

// MARK: - 仅监听本机回环的轻量化 HTTP 服务（127.0.0.1:18766）

private final class LocalHttpServer {
    let port: UInt16
    private let stateLock = NSLock()
    private var serverFd: Int32 = -1
    private var running = false
    private let acceptQueue = DispatchQueue(label: "com.examassistant.macreceiver.accept")
    private let workerQueue = DispatchQueue(label: "com.examassistant.macreceiver.worker", attributes: .concurrent)

    var onAnswer: (([String: Any]) -> (seq: Int, accepted: Bool))?
    var onStatus: (([String: Any]) -> Void)?
    var onClearHistory: (() -> Int)?
    var onWindowControl: ((Bool) -> Void)?
    var onQuit: (() -> Void)?
    var onHealth: (() -> [String: Any])?

    init(port: UInt16) {
        self.port = port
    }

    func start() throws {
        let fd = Darwin.socket(AF_INET, SOCK_STREAM, 0)
        guard fd >= 0 else {
            throw NSError(domain: "LocalHttpServer", code: Int(errno), userInfo: [NSLocalizedDescriptionKey: "创建套接字失败：\(String(cString: strerror(errno)))"])
        }

        var reuse: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &reuse, socklen_t(MemoryLayout<Int32>.size))

        var addr = sockaddr_in()
        addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_port = port.bigEndian
        addr.sin_addr = in_addr(s_addr: inet_addr("127.0.0.1"))

        let bindResult = withUnsafePointer(to: &addr) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
                Darwin.bind(fd, sockPtr, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        if bindResult != 0 {
            let err = errno
            Darwin.close(fd)
            let reason = err == EADDRINUSE
                ? "端口 \(port) 已被占用（可能已启动了另一个 Mac 原生窗实例）。"
                : "绑定 127.0.0.1:\(port) 失败：\(String(cString: strerror(err)))"
            throw NSError(domain: "LocalHttpServer", code: Int(err), userInfo: [NSLocalizedDescriptionKey: reason])
        }

        if Darwin.listen(fd, 32) != 0 {
            let err = errno
            Darwin.close(fd)
            throw NSError(domain: "LocalHttpServer", code: Int(err), userInfo: [NSLocalizedDescriptionKey: "监听端口 \(port) 失败：\(String(cString: strerror(err)))"])
        }

        stateLock.lock()
        serverFd = fd
        running = true
        stateLock.unlock()
        acceptQueue.async { [weak self] in
            self?.acceptLoop()
        }
    }

    func stop() {
        stateLock.lock()
        running = false
        let fd = serverFd
        serverFd = -1
        stateLock.unlock()
        if fd >= 0 {
            Darwin.shutdown(fd, SHUT_RDWR)
            Darwin.close(fd)
        }
    }

    private func currentListenState() -> (running: Bool, fd: Int32) {
        stateLock.lock()
        let state = (running, serverFd)
        stateLock.unlock()
        return state
    }

    private func acceptLoop() {
        while true {
            let state = currentListenState()
            if !state.running || state.fd < 0 { break }
            var clientAddr = sockaddr_in()
            var addrLen = socklen_t(MemoryLayout<sockaddr_in>.size)
            let clientFd = withUnsafeMutablePointer(to: &clientAddr) { ptr in
                ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
                    Darwin.accept(state.fd, sockPtr, &addrLen)
                }
            }
            if clientFd < 0 {
                let err = errno
                if !currentListenState().running { break }
                if err == EBADF || err == EINVAL { break }
                if err != EINTR {
                    usleep(50_000)
                }
                continue
            }
            workerQueue.async { [weak self] in
                self?.handleClient(clientFd)
            }
        }
    }

    private func handleClient(_ fd: Int32) {
        defer { Darwin.close(fd) }

        var timeout = timeval(tv_sec: 5, tv_usec: 0)
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
        setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
        var noSigPipe: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &noSigPipe, socklen_t(MemoryLayout<Int32>.size))

        guard let request = readHttpRequest(fd) else {
            return
        }
        if request.tooLarge {
            sendJson(fd, status: 413, statusText: "Payload Too Large", body: ["error": "请求体积超过限制"])
            return
        }

        if request.method == "OPTIONS" {
            sendEmpty(fd, status: 204, statusText: "No Content")
            return
        }

        if request.method == "GET" && (request.path == "/health" || request.path == "/") {
            let info = onHealth?() ?? ["ok": true, "version": appVersion, "port": Int(port)]
            sendJson(fd, status: 200, statusText: "OK", body: info)
            return
        }

        if request.method != "POST" || !["/answer", "/status", "/clear-history", "/window", "/quit"].contains(request.path) {
            sendJson(fd, status: 404, statusText: "Not Found", body: ["error": "未找到此接口"])
            return
        }

        if !isAllowedLocalWriter(headers: request.headers) {
            sendJson(fd, status: 403, statusText: "Forbidden", body: ["error": "只接受本机扩展或本机工具推送"])
            return
        }

        if request.path == "/quit" {
            sendJson(fd, status: 200, statusText: "OK", body: ["ok": true, "quitting": true])
            onQuit?()
            return
        }

        if request.path == "/clear-history" {
            let cleared = onClearHistory?() ?? 0
            sendJson(fd, status: 200, statusText: "OK", body: ["ok": true, "cleared": cleared])
            return
        }

        guard let contentType = request.headers["content-type"]?.lowercased(), contentType.contains("application/json") else {
            sendJson(fd, status: 415, statusText: "Unsupported Media Type", body: ["error": "请求格式必须是 JSON"])
            return
        }

        guard !request.body.isEmpty,
              let jsonObj = try? JSONSerialization.jsonObject(with: request.body, options: []),
              let payload = jsonObj as? [String: Any] else {
            sendJson(fd, status: 400, statusText: "Bad Request", body: ["error": "JSON 数据无效"])
            return
        }

        if request.path == "/window" {
            let visible = (payload["visible"] as? Bool) ?? true
            onWindowControl?(visible)
            sendJson(fd, status: 200, statusText: "OK", body: ["ok": true, "visible": visible])
            return
        }

        if request.path == "/status" {
            onStatus?(payload)
            sendJson(fd, status: 200, statusText: "OK", body: ["ok": true])
            return
        }

        let status = (payload["status"] as? String) ?? "done"
        if !["idle", "loading", "done", "error", "ping"].contains(status) {
            sendJson(fd, status: 400, statusText: "Bad Request", body: ["error": "推送状态无效"])
            return
        }

        let res = onAnswer?(payload) ?? (seq: 0, accepted: false)
        sendJson(fd, status: 200, statusText: "OK", body: ["ok": true, "seq": res.seq, "window": "mac_native"])
    }

    private func isAllowedLocalWriter(headers: [String: String]) -> Bool {
        for key in proxyHeaders where headers[key] != nil {
            return false
        }
        guard let host = headers["host"]?.lowercased() else {
            return false
        }
        let validHosts = ["127.0.0.1:\(port)", "localhost:\(port)", "[::1]:\(port)"]
        if !validHosts.contains(host) {
            return false
        }
        if let origin = headers["origin"] {
            let range = NSRange(origin.startIndex..<origin.endIndex, in: origin)
            return allowedOriginRegex.firstMatch(in: origin, options: [], range: range) != nil
        }
        return true
    }

    private struct ParsedRequest {
        let method: String
        let path: String
        let headers: [String: String]
        let body: Data
        let tooLarge: Bool
    }

    private func readHttpRequest(_ fd: Int32) -> ParsedRequest? {
        var buffer = Data()
        var chunk = [UInt8](repeating: 0, count: 4096)
        let separator = Data("\r\n\r\n".utf8)
        var headerEndRange: Range<Data.Index>?

        while headerEndRange == nil {
            let n = Darwin.read(fd, &chunk, chunk.count)
            if n <= 0 { return nil }
            buffer.append(chunk, count: n)
            headerEndRange = buffer.range(of: separator)
            if buffer.count > 65536 && headerEndRange == nil {
                return ParsedRequest(method: "", path: "", headers: [:], body: Data(), tooLarge: true)
            }
        }

        guard let range = headerEndRange,
              let headerString = String(data: buffer.subdata(in: 0..<range.lowerBound), encoding: .utf8) else {
            return nil
        }

        let lines = headerString.components(separatedBy: "\r\n")
        guard let requestLine = lines.first else { return nil }
        let parts = requestLine.split(separator: " ")
        guard parts.count >= 2 else { return nil }

        let method = String(parts[0]).uppercased()
        let rawTarget = String(parts[1])
        let path = rawTarget.split(separator: "?", maxSplits: 1).first.map(String.init) ?? rawTarget

        var headers: [String: String] = [:]
        for line in lines.dropFirst() {
            guard let colon = line.firstIndex(of: ":") else { continue }
            let key = line[..<colon].trimmingCharacters(in: .whitespaces).lowercased()
            let val = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
            headers[key] = val
        }

        let contentLength = Int(headers["content-length"] ?? "0") ?? 0
        if contentLength < 0 || contentLength > maxBodyBytes || headers["transfer-encoding"] != nil {
            return ParsedRequest(method: method, path: path, headers: headers, body: Data(), tooLarge: true)
        }

        var body = buffer.subdata(in: range.upperBound..<buffer.endIndex)
        while body.count < contentLength {
            let remaining = contentLength - body.count
            let toRead = min(chunk.count, remaining)
            let n = Darwin.read(fd, &chunk, toRead)
            if n <= 0 { return nil }
            body.append(chunk, count: n)
        }
        if body.count > contentLength {
            body = body.subdata(in: 0..<contentLength)
        }

        return ParsedRequest(method: method, path: path, headers: headers, body: body, tooLarge: false)
    }

    private func sendJson(_ fd: Int32, status: Int, statusText: String, body: [String: Any]) {
        let data = (try? JSONSerialization.data(withJSONObject: body, options: [])) ?? Data("{}".utf8)
        let header = [
            "HTTP/1.1 \(status) \(statusText)",
            "Content-Type: application/json; charset=utf-8",
            "Content-Length: \(data.count)",
            "Cache-Control: no-store",
            "X-Content-Type-Options: nosniff",
            "Connection: close",
            "",
            "",
        ].joined(separator: "\r\n")
        writeAll(fd, Data(header.utf8))
        writeAll(fd, data)
    }

    private func sendEmpty(_ fd: Int32, status: Int, statusText: String) {
        let header = [
            "HTTP/1.1 \(status) \(statusText)",
            "Content-Length: 0",
            "Access-Control-Allow-Origin: *",
            "Access-Control-Allow-Methods: GET, POST, OPTIONS",
            "Access-Control-Allow-Headers: Content-Type",
            "Connection: close",
            "",
            "",
        ].joined(separator: "\r\n")
        writeAll(fd, Data(header.utf8))
    }

    private func writeAll(_ fd: Int32, _ data: Data) {
        data.withUnsafeBytes { rawBuf in
            guard let base = rawBuf.baseAddress else { return }
            var sent = 0
            while sent < data.count {
                let n = Darwin.write(fd, base.advanced(by: sent), data.count - sent)
                if n <= 0 { break }
                sent += n
            }
        }
    }
}

// MARK: - 非激活置顶防录屏窗口（点击/拖动不抢占浏览器焦点，不触发网页切屏检测）

private final class StealthPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

private final class FlatButton: NSButton {
    var isToggled = false { didSet { applyStyle() } }
    var tone: Tone = .neutral { didSet { applyStyle() } }
    override var title: String { didSet { applyStyle() } }

    enum Tone {
        case neutral
        case accent
        case success
    }

    init(title: String, target: AnyObject?, action: Selector?) {
        super.init(frame: .zero)
        self.title = title
        self.target = target
        self.action = action
        isBordered = false
        wantsLayer = true
        font = NSFont.systemFont(ofSize: 11, weight: .semibold)
        setButtonType(.momentaryPushIn)
        layer?.cornerRadius = 5
        layer?.borderWidth = 1
        translatesAutoresizingMaskIntoConstraints = false
        heightAnchor.constraint(equalToConstant: 24).isActive = true
        applyStyle()
    }

    required init?(coder: NSCoder) { fatalError() }

    override var intrinsicContentSize: NSSize {
        let base = super.intrinsicContentSize
        return NSSize(width: max(base.width + 14, 34), height: 24)
    }

    override var isEnabled: Bool {
        didSet {
            alphaValue = isEnabled ? 1.0 : 0.42
        }
    }

    private func applyStyle() {
        let textColor: NSColor
        let bgColor: NSColor
        let borderColor: NSColor
        if isToggled {
            switch tone {
            case .success:
                textColor = Palette.successText
                bgColor = Palette.successSoft
                borderColor = Palette.success.withAlphaComponent(0.42)
            case .accent, .neutral:
                textColor = Palette.accentText
                bgColor = Palette.accentSoft
                borderColor = Palette.accent.withAlphaComponent(0.55)
            }
        } else {
            textColor = Palette.textSecondary
            bgColor = Palette.elevated
            borderColor = Palette.borderStrong
        }
        layer?.backgroundColor = bgColor.cgColor
        layer?.borderColor = borderColor.cgColor
        attributedTitle = NSAttributedString(
            string: title,
            attributes: [
                .foregroundColor: textColor,
                .font: NSFont.systemFont(ofSize: 11, weight: .semibold),
            ]
        )
    }
}

private final class PillBadge: NSView {
    private let dot = NSView()
    private let label = NSTextField(labelWithString: "")

    init(text: String) {
        super.init(frame: .zero)
        wantsLayer = true
        translatesAutoresizingMaskIntoConstraints = false
        layer?.cornerRadius = 9
        layer?.borderWidth = 1

        dot.wantsLayer = true
        dot.translatesAutoresizingMaskIntoConstraints = false
        dot.layer?.cornerRadius = 3

        label.translatesAutoresizingMaskIntoConstraints = false
        label.font = NSFont.systemFont(ofSize: 10.5, weight: .semibold)
        label.lineBreakMode = .byTruncatingTail
        label.stringValue = text

        addSubview(dot)
        addSubview(label)
        NSLayoutConstraint.activate([
            heightAnchor.constraint(equalToConstant: 19),
            dot.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 7),
            dot.centerYAnchor.constraint(equalTo: centerYAnchor),
            dot.widthAnchor.constraint(equalToConstant: 6),
            dot.heightAnchor.constraint(equalToConstant: 6),
            label.leadingAnchor.constraint(equalTo: dot.trailingAnchor, constant: 5),
            label.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -8),
            label.centerYAnchor.constraint(equalTo: centerYAnchor),
        ])
        setStyle(dotColor: Palette.textMuted, textColor: Palette.textSecondary, bgColor: Palette.elevated, borderColor: Palette.border)
    }

    required init?(coder: NSCoder) { fatalError() }

    func update(text: String, dotColor: NSColor, textColor: NSColor, bgColor: NSColor, borderColor: NSColor) {
        label.stringValue = text
        setStyle(dotColor: dotColor, textColor: textColor, bgColor: bgColor, borderColor: borderColor)
    }

    private func setStyle(dotColor: NSColor, textColor: NSColor, bgColor: NSColor, borderColor: NSColor) {
        dot.layer?.backgroundColor = dotColor.cgColor
        label.textColor = textColor
        layer?.backgroundColor = bgColor.cgColor
        layer?.borderColor = borderColor.cgColor
    }
}

private final class DraggableBarView: NSView {
    override func mouseDown(with event: NSEvent) {
        window?.performDrag(with: event)
    }
}

// MARK: - 主窗口控制器与菜单栏托盘

private final class AppController: NSObject, NSApplicationDelegate, NSWindowDelegate {
    private let port: UInt16
    private let store = ReceiverStore()
    private let server: LocalHttpServer
    private let defaults = UserDefaults.standard

    private var panel: StealthPanel!
    private var statusItem: NSStatusItem!
    private var toggleVisibilityItem: NSMenuItem!
    private var protectMenuItem: NSMenuItem!
    private var alwaysOnTopMenuItem: NSMenuItem!

    // 偏好键
    private let keyFrame = "mac_receiver_frame_v1"
    private let keyMode = "mac_receiver_mode_v1"
    private let keyScale = "mac_receiver_scale_v1"
    private let keyOpacity = "mac_receiver_opacity_v1"

    private var showDetailsMode = false // false=纯答案, true=含解析
    private var peekExpanded = false
    private var fontScaleIndex = 0      // 0=标准, 1=偏大, 2=特大
    private let opacitySteps: [CGFloat] = [0.96, 0.82, 0.64, 0.45]
    private var opacityIndex = 0
    private var sharingProtected = true
    private var alwaysOnTop = true

    // UI 控件
    private var shieldBadge: PillBadge!
    private var autoBadge: PillBadge!
    private var modeBtn: FlatButton!
    private var scaleBtn: FlatButton!
    private var opacityBtn: FlatButton!
    private var copyBtn: FlatButton!
    private var hideBtn: FlatButton!

    private var metaTypeLabel: NSTextField!
    private var metaModelLabel: NSTextField!
    private var metaTimeLabel: NSTextField!
    private var answerLabel: NSTextField!
    private var peekRow: NSView!
    private var peekBtn: FlatButton!
    private var detailScroll: NSScrollView!
    private var detailTextView: NSTextView!

    private var prevBtn: FlatButton!
    private var nextBtn: FlatButton!
    private var liveBtn: FlatButton!
    private var clearHistBtn: FlatButton!
    private var historyLabel: NSTextField!
    private var portLabel: NSTextField!

    private var sigIntSource: DispatchSourceSignal?
    private var sigTermSource: DispatchSourceSignal?

    init(port: UInt16) {
        self.port = port
        self.server = LocalHttpServer(port: port)
        super.init()
        loadPreferences()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
        buildPanel()
        buildStatusItem()
        setupSignalHandlers()
        renderAll()

        server.onAnswer = { [weak self] payload in
            guard let self = self else { return (0, false) }
            var result: (seq: Int, accepted: Bool) = (0, false)
            DispatchQueue.main.sync {
                let prevDisplayedSeq = self.store.displayedEntry().entry.seq
                let prevHistoryCount = self.store.history.count
                result = self.store.publish(payload)
                let nextDisplayedSeq = self.store.displayedEntry().entry.seq
                if nextDisplayedSeq != prevDisplayedSeq || self.store.history.count != prevHistoryCount {
                    if nextDisplayedSeq != prevDisplayedSeq {
                        self.peekExpanded = false
                    }
                    self.renderAll()
                } else {
                    self.renderBadges()
                }
                if result.accepted && !self.panel.isVisible {
                    self.panel.orderFrontRegardless()
                    self.updateStatusMenuTitles()
                }
            }
            return result
        }

        server.onStatus = { [weak self] payload in
            guard let self = self else { return }
            DispatchQueue.main.async {
                self.store.applyExtensionStatus(payload)
                self.renderBadges()
            }
        }

        server.onClearHistory = { [weak self] in
            guard let self = self else { return 0 }
            var cleared = 0
            DispatchQueue.main.sync {
                cleared = self.store.clearHistory()
                self.peekExpanded = false
                self.renderAll()
            }
            return cleared
        }

        server.onWindowControl = { [weak self] visible in
            guard let self = self else { return }
            DispatchQueue.main.async {
                if visible {
                    self.panel.orderFrontRegardless()
                } else {
                    self.panel.orderOut(nil)
                }
                self.updateStatusMenuTitles()
            }
        }

        server.onQuit = {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.06) {
                NSApp.terminate(nil)
            }
        }

        server.onHealth = { [weak self] in
            guard let self = self else { return ["ok": true] }
            var snapshot: [String: Any] = [:]
            DispatchQueue.main.sync {
                snapshot = [
                    "ok": true,
                    "version": appVersion,
                    "port": Int(self.port),
                    "sharingProtected": self.sharingProtected,
                    "sharingType": self.panel.sharingType.rawValue,
                    "visible": self.panel.isVisible,
                    "seq": self.store.latest.seq,
                    "historyCount": self.store.history.count,
                    "autoRecognizeEnabled": self.store.extensionStatus.autoRecognizeEnabled as Any,
                ]
            }
            return snapshot
        }

        do {
            try server.start()
        } catch {
            fputs("Mac 原生窗启动失败：\(error.localizedDescription)\n", stderr)
            NSApp.terminate(nil)
            return
        }

        panel.orderFrontRegardless()
        print("考题 Mac 原生防录屏窗 v\(appVersion) 已启动", terminator: "\n")
        print("本机监听地址 http://127.0.0.1:\(port)/answer", terminator: "\n")
        print("防录屏保护已启用（NSWindow.sharingType = .none），点击窗口不抢占浏览器焦点。", terminator: "\n")
        print("可在右上角菜单栏控制显示/隐藏，或按 Ctrl+C 退出。", terminator: "\n")
        fflush(stdout)
    }

    func applicationWillTerminate(_ notification: Notification) {
        saveWindowFrame()
        server.stop()
    }

    private func setupSignalHandlers() {
        signal(SIGINT, SIG_IGN)
        signal(SIGTERM, SIG_IGN)
        let intSrc = DispatchSource.makeSignalSource(signal: SIGINT, queue: .main)
        intSrc.setEventHandler { NSApp.terminate(nil) }
        intSrc.resume()
        sigIntSource = intSrc

        let termSrc = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
        termSrc.setEventHandler { NSApp.terminate(nil) }
        termSrc.resume()
        sigTermSource = termSrc
    }

    private func loadPreferences() {
        showDetailsMode = defaults.string(forKey: keyMode) == "qa"
        let savedScale = defaults.integer(forKey: keyScale)
        if (0...2).contains(savedScale) { fontScaleIndex = savedScale }
        if defaults.object(forKey: keyOpacity) != nil {
            let idx = defaults.integer(forKey: keyOpacity)
            if (0..<opacitySteps.count).contains(idx) { opacityIndex = idx }
        }
    }

    private func savePreferences() {
        defaults.set(showDetailsMode ? "qa" : "answer_only", forKey: keyMode)
        defaults.set(fontScaleIndex, forKey: keyScale)
        defaults.set(opacityIndex, forKey: keyOpacity)
    }

    private func saveWindowFrame() {
        guard panel != nil else { return }
        defaults.set(NSStringFromRect(panel.frame), forKey: keyFrame)
    }

    private func defaultFrame() -> NSRect {
        let w: CGFloat = 384
        let h: CGFloat = 296
        if let screen = NSScreen.main {
            let vf = screen.visibleFrame
            return NSRect(x: vf.maxX - w - 24, y: vf.maxY - h - 32, width: w, height: h)
        }
        return NSRect(x: 800, y: 500, width: w, height: h)
    }

    private func buildPanel() {
        let initialFrame: NSRect
        if let raw = defaults.string(forKey: keyFrame) {
            let parsed = NSRectFromString(raw)
            let onScreen = NSScreen.screens.isEmpty || NSScreen.screens.contains { $0.visibleFrame.intersects(parsed) }
            initialFrame = (parsed.width >= 300 && parsed.height >= 170 && onScreen) ? parsed : defaultFrame()
        } else {
            initialFrame = defaultFrame()
        }

        panel = StealthPanel(
            contentRect: initialFrame,
            styleMask: [.nonactivatingPanel, .resizable, .borderless],
            backing: .buffered,
            defer: false
        )
        panel.delegate = self
        panel.isFloatingPanel = true
        panel.level = alwaysOnTop ? .floating : .normal
        panel.becomesKeyOnlyIfNeeded = true
        panel.hidesOnDeactivate = false
        panel.isReleasedWhenClosed = false
        panel.isMovableByWindowBackground = true
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.minSize = NSSize(width: 320, height: 176)
        panel.maxSize = NSSize(width: 760, height: 760)
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        panel.sharingType = sharingProtected ? .none : .readOnly
        panel.alphaValue = opacitySteps[opacityIndex]

        let root = NSView(frame: initialFrame)
        root.wantsLayer = true
        root.layer?.backgroundColor = Palette.canvas.cgColor
        root.layer?.cornerRadius = 10
        root.layer?.borderWidth = 1
        root.layer?.borderColor = Palette.borderStrong.cgColor
        root.layer?.masksToBounds = true
        panel.contentView = root

        // 顶部栏（可拖动）
        let header = DraggableBarView()
        header.wantsLayer = true
        header.layer?.backgroundColor = Palette.surface.cgColor
        header.translatesAutoresizingMaskIntoConstraints = false

        let headerSep = makeDivider()
        let titleLabel = NSTextField(labelWithString: "考题原生窗")
        titleLabel.translatesAutoresizingMaskIntoConstraints = false
        titleLabel.font = NSFont.systemFont(ofSize: 12.5, weight: .semibold)
        titleLabel.textColor = Palette.textPrimary

        shieldBadge = PillBadge(text: "防录屏")
        autoBadge = PillBadge(text: "自动：待同步")

        let headerRight = NSStackView()
        headerRight.translatesAutoresizingMaskIntoConstraints = false
        headerRight.orientation = .horizontal
        headerRight.spacing = 4

        hideBtn = FlatButton(title: "隐藏", target: self, action: #selector(toggleWindowVisibility))
        headerRight.addArrangedSubview(hideBtn)

        header.addSubview(titleLabel)
        header.addSubview(shieldBadge)
        header.addSubview(autoBadge)
        header.addSubview(headerRight)

        // 控制工具条
        let toolbar = NSView()
        toolbar.wantsLayer = true
        toolbar.layer?.backgroundColor = Palette.canvas.cgColor
        toolbar.translatesAutoresizingMaskIntoConstraints = false
        let toolbarSep = makeDivider()

        modeBtn = FlatButton(title: "纯答案", target: self, action: #selector(toggleDisplayMode))
        modeBtn.tone = .accent
        scaleBtn = FlatButton(title: "字号：标准", target: self, action: #selector(cycleFontScale))
        opacityBtn = FlatButton(title: "透明 96%", target: self, action: #selector(cycleOpacity))
        copyBtn = FlatButton(title: "复制", target: self, action: #selector(copyDisplayedAnswer))
        copyBtn.tone = .success

        let toolStack = NSStackView(views: [modeBtn, scaleBtn, opacityBtn, copyBtn])
        toolStack.translatesAutoresizingMaskIntoConstraints = false
        toolStack.orientation = .horizontal
        toolStack.spacing = 6
        toolbar.addSubview(toolStack)

        // 内容区
        let bodyWrap = NSView()
        bodyWrap.translatesAutoresizingMaskIntoConstraints = false

        metaTypeLabel = NSTextField(labelWithString: "已就绪")
        metaTypeLabel.translatesAutoresizingMaskIntoConstraints = false
        metaTypeLabel.font = NSFont.systemFont(ofSize: 11.5, weight: .semibold)
        metaTypeLabel.textColor = Palette.textSecondary
        metaTypeLabel.lineBreakMode = .byTruncatingTail

        metaModelLabel = NSTextField(labelWithString: "")
        metaModelLabel.translatesAutoresizingMaskIntoConstraints = false
        metaModelLabel.font = NSFont.monospacedSystemFont(ofSize: 10.5, weight: .medium)
        metaModelLabel.textColor = Palette.textMuted
        metaModelLabel.lineBreakMode = .byTruncatingMiddle

        metaTimeLabel = NSTextField(labelWithString: "--:--:--")
        metaTimeLabel.translatesAutoresizingMaskIntoConstraints = false
        metaTimeLabel.font = NSFont.monospacedDigitSystemFont(ofSize: 11, weight: .regular)
        metaTimeLabel.textColor = Palette.textMuted
        metaTimeLabel.alignment = .right
        metaTimeLabel.setContentCompressionResistancePriority(.required, for: .horizontal)

        answerLabel = NSTextField(wrappingLabelWithString: "等待识题")
        answerLabel.translatesAutoresizingMaskIntoConstraints = false
        answerLabel.isSelectable = true
        answerLabel.maximumNumberOfLines = 4
        answerLabel.lineBreakMode = .byWordWrapping

        // 纯答案模式下的按需展开条
        peekRow = NSView()
        peekRow.translatesAutoresizingMaskIntoConstraints = false
        let peekHint = NSTextField(labelWithString: "包含解析或题干")
        peekHint.translatesAutoresizingMaskIntoConstraints = false
        peekHint.font = NSFont.systemFont(ofSize: 11, weight: .regular)
        peekHint.textColor = Palette.textMuted
        peekBtn = FlatButton(title: "展开解析", target: self, action: #selector(togglePeek))
        peekRow.addSubview(peekHint)
        peekRow.addSubview(peekBtn)
        NSLayoutConstraint.activate([
            peekHint.leadingAnchor.constraint(equalTo: peekRow.leadingAnchor),
            peekHint.centerYAnchor.constraint(equalTo: peekRow.centerYAnchor),
            peekBtn.trailingAnchor.constraint(equalTo: peekRow.trailingAnchor),
            peekBtn.topAnchor.constraint(equalTo: peekRow.topAnchor),
            peekBtn.bottomAnchor.constraint(equalTo: peekRow.bottomAnchor),
        ])

        // 题目与解析滚动区
        detailScroll = NSScrollView()
        detailScroll.translatesAutoresizingMaskIntoConstraints = false
        detailScroll.hasVerticalScroller = true
        detailScroll.autohidesScrollers = true
        detailScroll.borderType = .noBorder
        detailScroll.drawsBackground = true
        detailScroll.backgroundColor = Palette.surface
        detailScroll.wantsLayer = true
        detailScroll.layer?.cornerRadius = 6
        detailScroll.layer?.borderWidth = 1
        detailScroll.layer?.borderColor = Palette.border.cgColor

        detailTextView = NSTextView(frame: .zero)
        detailTextView.isEditable = false
        detailTextView.isSelectable = true
        detailTextView.drawsBackground = false
        detailTextView.textContainerInset = NSSize(width: 8, height: 8)
        detailTextView.font = NSFont.systemFont(ofSize: 12.5, weight: .regular)
        detailTextView.textColor = Palette.textPrimary
        detailTextView.isVerticallyResizable = true
        detailTextView.isHorizontallyResizable = false
        detailTextView.autoresizingMask = [.width]
        detailTextView.textContainer?.widthTracksTextView = true
        detailScroll.documentView = detailTextView

        let mainStack = NSStackView(views: [answerLabel, peekRow, detailScroll])
        mainStack.translatesAutoresizingMaskIntoConstraints = false
        mainStack.orientation = .vertical
        mainStack.alignment = .leading
        mainStack.spacing = 8
        mainStack.detachesHiddenViews = true
        answerLabel.widthAnchor.constraint(equalTo: mainStack.widthAnchor).isActive = true
        peekRow.widthAnchor.constraint(equalTo: mainStack.widthAnchor).isActive = true
        detailScroll.widthAnchor.constraint(equalTo: mainStack.widthAnchor).isActive = true
        let detailMinH = detailScroll.heightAnchor.constraint(greaterThanOrEqualToConstant: 56)
        detailMinH.priority = .defaultHigh
        detailMinH.isActive = true

        bodyWrap.addSubview(metaTypeLabel)
        bodyWrap.addSubview(metaModelLabel)
        bodyWrap.addSubview(metaTimeLabel)
        bodyWrap.addSubview(mainStack)

        // 底栏（历史切换与端口提示）
        let footerSep = makeDivider()
        let footer = NSView()
        footer.wantsLayer = true
        footer.layer?.backgroundColor = Palette.surface.cgColor
        footer.translatesAutoresizingMaskIntoConstraints = false

        prevBtn = FlatButton(title: "上一条", target: self, action: #selector(viewOlderHistory))
        nextBtn = FlatButton(title: "下一条", target: self, action: #selector(viewNewerHistory))
        liveBtn = FlatButton(title: "最新", target: self, action: #selector(jumpToLive))
        liveBtn.tone = .accent
        clearHistBtn = FlatButton(title: "清空", target: self, action: #selector(clearAllHistory))
        clearHistBtn.toolTip = "一键清空全部识题历史"

        historyLabel = NSTextField(labelWithString: "暂无历史")
        historyLabel.translatesAutoresizingMaskIntoConstraints = false
        historyLabel.font = NSFont.monospacedDigitSystemFont(ofSize: 10.5, weight: .medium)
        historyLabel.textColor = Palette.textMuted
        historyLabel.lineBreakMode = .byTruncatingTail

        portLabel = NSTextField(labelWithString: ":\(port)")
        portLabel.translatesAutoresizingMaskIntoConstraints = false
        portLabel.font = NSFont.monospacedDigitSystemFont(ofSize: 10.5, weight: .regular)
        portLabel.textColor = Palette.textMuted

        let navStack = NSStackView(views: [prevBtn, nextBtn, liveBtn, clearHistBtn])
        navStack.translatesAutoresizingMaskIntoConstraints = false
        navStack.orientation = .horizontal
        navStack.spacing = 4

        footer.addSubview(navStack)
        footer.addSubview(historyLabel)
        footer.addSubview(portLabel)

        root.addSubview(header)
        root.addSubview(headerSep)
        root.addSubview(toolbar)
        root.addSubview(toolbarSep)
        root.addSubview(bodyWrap)
        root.addSubview(footerSep)
        root.addSubview(footer)

        NSLayoutConstraint.activate([
            header.topAnchor.constraint(equalTo: root.topAnchor),
            header.leadingAnchor.constraint(equalTo: root.leadingAnchor),
            header.trailingAnchor.constraint(equalTo: root.trailingAnchor),
            header.heightAnchor.constraint(equalToConstant: 36),

            titleLabel.leadingAnchor.constraint(equalTo: header.leadingAnchor, constant: 12),
            titleLabel.centerYAnchor.constraint(equalTo: header.centerYAnchor),
            shieldBadge.leadingAnchor.constraint(equalTo: titleLabel.trailingAnchor, constant: 7),
            shieldBadge.centerYAnchor.constraint(equalTo: header.centerYAnchor),
            autoBadge.leadingAnchor.constraint(equalTo: shieldBadge.trailingAnchor, constant: 5),
            autoBadge.centerYAnchor.constraint(equalTo: header.centerYAnchor),
            headerRight.trailingAnchor.constraint(equalTo: header.trailingAnchor, constant: -10),
            headerRight.centerYAnchor.constraint(equalTo: header.centerYAnchor),
            autoBadge.trailingAnchor.constraint(lessThanOrEqualTo: headerRight.leadingAnchor, constant: -6),

            headerSep.topAnchor.constraint(equalTo: header.bottomAnchor),
            headerSep.leadingAnchor.constraint(equalTo: root.leadingAnchor),
            headerSep.trailingAnchor.constraint(equalTo: root.trailingAnchor),

            toolbar.topAnchor.constraint(equalTo: headerSep.bottomAnchor),
            toolbar.leadingAnchor.constraint(equalTo: root.leadingAnchor),
            toolbar.trailingAnchor.constraint(equalTo: root.trailingAnchor),
            toolbar.heightAnchor.constraint(equalToConstant: 36),

            toolStack.leadingAnchor.constraint(equalTo: toolbar.leadingAnchor, constant: 12),
            toolStack.trailingAnchor.constraint(lessThanOrEqualTo: toolbar.trailingAnchor, constant: -12),
            toolStack.centerYAnchor.constraint(equalTo: toolbar.centerYAnchor),

            toolbarSep.topAnchor.constraint(equalTo: toolbar.bottomAnchor),
            toolbarSep.leadingAnchor.constraint(equalTo: root.leadingAnchor),
            toolbarSep.trailingAnchor.constraint(equalTo: root.trailingAnchor),

            bodyWrap.topAnchor.constraint(equalTo: toolbarSep.bottomAnchor),
            bodyWrap.leadingAnchor.constraint(equalTo: root.leadingAnchor),
            bodyWrap.trailingAnchor.constraint(equalTo: root.trailingAnchor),
            bodyWrap.bottomAnchor.constraint(equalTo: footerSep.topAnchor),

            metaTypeLabel.topAnchor.constraint(equalTo: bodyWrap.topAnchor, constant: 10),
            metaTypeLabel.leadingAnchor.constraint(equalTo: bodyWrap.leadingAnchor, constant: 12),
            metaModelLabel.leadingAnchor.constraint(equalTo: metaTypeLabel.trailingAnchor, constant: 8),
            metaModelLabel.centerYAnchor.constraint(equalTo: metaTypeLabel.centerYAnchor),
            metaTimeLabel.trailingAnchor.constraint(equalTo: bodyWrap.trailingAnchor, constant: -12),
            metaTimeLabel.centerYAnchor.constraint(equalTo: metaTypeLabel.centerYAnchor),
            metaModelLabel.trailingAnchor.constraint(lessThanOrEqualTo: metaTimeLabel.leadingAnchor, constant: -8),

            mainStack.topAnchor.constraint(equalTo: metaTypeLabel.bottomAnchor, constant: 8),
            mainStack.leadingAnchor.constraint(equalTo: bodyWrap.leadingAnchor, constant: 12),
            mainStack.trailingAnchor.constraint(equalTo: bodyWrap.trailingAnchor, constant: -12),
            mainStack.bottomAnchor.constraint(equalTo: bodyWrap.bottomAnchor, constant: -10),

            footerSep.leadingAnchor.constraint(equalTo: root.leadingAnchor),
            footerSep.trailingAnchor.constraint(equalTo: root.trailingAnchor),
            footerSep.bottomAnchor.constraint(equalTo: footer.topAnchor),

            footer.leadingAnchor.constraint(equalTo: root.leadingAnchor),
            footer.trailingAnchor.constraint(equalTo: root.trailingAnchor),
            footer.bottomAnchor.constraint(equalTo: root.bottomAnchor),
            footer.heightAnchor.constraint(equalToConstant: 36),

            navStack.leadingAnchor.constraint(equalTo: footer.leadingAnchor, constant: 10),
            navStack.centerYAnchor.constraint(equalTo: footer.centerYAnchor),
            historyLabel.leadingAnchor.constraint(equalTo: navStack.trailingAnchor, constant: 8),
            historyLabel.centerYAnchor.constraint(equalTo: footer.centerYAnchor),
            portLabel.trailingAnchor.constraint(equalTo: footer.trailingAnchor, constant: -10),
            portLabel.centerYAnchor.constraint(equalTo: footer.centerYAnchor),
            historyLabel.trailingAnchor.constraint(lessThanOrEqualTo: portLabel.leadingAnchor, constant: -6),
        ])
    }

    private func makeDivider() -> NSView {
        let v = NSView()
        v.wantsLayer = true
        v.layer?.backgroundColor = Palette.border.cgColor
        v.translatesAutoresizingMaskIntoConstraints = false
        v.heightAnchor.constraint(equalToConstant: 1).isActive = true
        return v
    }

    private func buildStatusItem() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        if let btn = statusItem.button {
            btn.title = "题"
            btn.font = NSFont.systemFont(ofSize: 12, weight: .semibold)
            btn.toolTip = "考题 Mac 原生防录屏窗 (127.0.0.1:\(port))"
        }

        let menu = NSMenu()
        toggleVisibilityItem = NSMenuItem(title: "隐藏原生窗", action: #selector(toggleWindowVisibility), keyEquivalent: "")
        toggleVisibilityItem.target = self
        menu.addItem(toggleVisibilityItem)

        let clearItem = NSMenuItem(title: "清屏恢复待机", action: #selector(clearDisplay), keyEquivalent: "")
        clearItem.target = self
        menu.addItem(clearItem)

        let clearHistItem = NSMenuItem(title: "清空识题历史", action: #selector(clearAllHistory), keyEquivalent: "")
        clearHistItem.target = self
        menu.addItem(clearHistItem)

        menu.addItem(.separator())

        protectMenuItem = NSMenuItem(title: "防录屏保护（系统共享排除）", action: #selector(toggleSharingProtection), keyEquivalent: "")
        protectMenuItem.target = self
        protectMenuItem.state = sharingProtected ? .on : .off
        menu.addItem(protectMenuItem)

        alwaysOnTopMenuItem = NSMenuItem(title: "窗口始终置顶", action: #selector(toggleAlwaysOnTop), keyEquivalent: "")
        alwaysOnTopMenuItem.target = self
        alwaysOnTopMenuItem.state = alwaysOnTop ? .on : .off
        menu.addItem(alwaysOnTopMenuItem)

        let resetPosItem = NSMenuItem(title: "重置窗口位置与大小", action: #selector(resetWindowPosition), keyEquivalent: "")
        resetPosItem.target = self
        menu.addItem(resetPosItem)

        menu.addItem(.separator())

        let quitItem = NSMenuItem(title: "退出 Mac 原生窗", action: #selector(quitApp), keyEquivalent: "q")
        quitItem.target = self
        menu.addItem(quitItem)

        statusItem.menu = menu
    }

    func windowDidMove(_ notification: Notification) { saveWindowFrame() }
    func windowDidResize(_ notification: Notification) { saveWindowFrame() }

    private func renderBadges() {
        if sharingProtected {
            shieldBadge.update(
                text: "防录屏",
                dotColor: Palette.success,
                textColor: Palette.successText,
                bgColor: Palette.successSoft,
                borderColor: Palette.success.withAlphaComponent(0.32)
            )
        } else {
            shieldBadge.update(
                text: "未隐藏录屏",
                dotColor: Palette.warningText,
                textColor: Palette.warningText,
                bgColor: Palette.warningSoft,
                borderColor: Palette.warningText.withAlphaComponent(0.35)
            )
        }

        switch store.extensionStatus.autoRecognizeEnabled {
        case .some(true):
            autoBadge.update(
                text: "自动：已开启",
                dotColor: Palette.success,
                textColor: Palette.successText,
                bgColor: Palette.successSoft,
                borderColor: Palette.success.withAlphaComponent(0.32)
            )
        case .some(false):
            autoBadge.update(
                text: "自动：已关闭",
                dotColor: Palette.textMuted,
                textColor: Palette.textSecondary,
                bgColor: Palette.elevated,
                borderColor: Palette.border
            )
        case .none:
            autoBadge.update(
                text: "自动：待同步",
                dotColor: Palette.textMuted,
                textColor: Palette.textMuted,
                bgColor: Palette.elevated,
                borderColor: Palette.border
            )
        }
    }

    private func renderAll() {
        renderBadges()

        modeBtn.title = showDetailsMode ? "含解析" : "纯答案"
        modeBtn.isToggled = showDetailsMode
        let scaleTitles = ["字号：标准", "字号：偏大", "字号：特大"]
        scaleBtn.title = scaleTitles[fontScaleIndex]
        opacityBtn.title = "透明 \(Int(round(opacitySteps[opacityIndex] * 100)))%"

        let (entry, histIdx) = store.displayedEntry()
        let isIdle = entry.status == "idle" || (entry.seq == 0 && entry.answer == "等待识题")
        let isLoading = entry.status == "loading"
        let isError = entry.status == "error"

        let metaParts = [entry.label, entry.qtype].filter { !$0.isEmpty }
        metaTypeLabel.stringValue = metaParts.isEmpty ? "已就绪" : metaParts.joined(separator: " · ")
        metaModelLabel.stringValue = entry.model
        metaModelLabel.isHidden = entry.model.isEmpty
        metaTimeLabel.stringValue = entry.timeText

        let singleSizes: [CGFloat] = [30, 38, 46]
        let multiSizes: [CGFloat] = [20, 24, 28]
        let ansText = isLoading ? "识题中…" : entry.answer
        answerLabel.stringValue = ansText

        if isIdle {
            answerLabel.font = NSFont.systemFont(ofSize: 20, weight: .semibold)
            answerLabel.textColor = Palette.textMuted
        } else if isLoading {
            answerLabel.font = NSFont.systemFont(ofSize: 20, weight: .semibold)
            answerLabel.textColor = Palette.accentText
        } else if isError {
            answerLabel.font = NSFont.systemFont(ofSize: 19, weight: .semibold)
            answerLabel.textColor = Palette.dangerText
        } else {
            let size = ansText.count > 10 ? multiSizes[fontScaleIndex] : singleSizes[fontScaleIndex]
            answerLabel.font = NSFont.monospacedDigitSystemFont(ofSize: size, weight: .bold)
            answerLabel.textColor = Palette.successText
        }

        copyBtn.isEnabled = !isIdle && !isLoading && !entry.answer.isEmpty

        let hasExtra = !entry.reason.isEmpty || !entry.question.isEmpty
        peekRow.isHidden = !(hasExtra && !showDetailsMode)
        peekBtn.title = peekExpanded ? "收起解析" : "展开解析"

        let showDetails = hasExtra && (showDetailsMode || peekExpanded)
        detailScroll.isHidden = !showDetails
        if showDetails {
            let attr = NSMutableAttributedString()
            if !entry.reason.isEmpty {
                attr.append(NSAttributedString(string: "考点解析\n", attributes: [
                    .font: NSFont.systemFont(ofSize: 11, weight: .semibold),
                    .foregroundColor: Palette.textMuted,
                ]))
                attr.append(NSAttributedString(string: entry.reason + (entry.question.isEmpty ? "" : "\n\n"), attributes: [
                    .font: NSFont.systemFont(ofSize: 12.5, weight: .regular),
                    .foregroundColor: Palette.textPrimary,
                ]))
            }
            if !entry.question.isEmpty {
                attr.append(NSAttributedString(string: "题干核对\n", attributes: [
                    .font: NSFont.systemFont(ofSize: 11, weight: .semibold),
                    .foregroundColor: Palette.textMuted,
                ]))
                attr.append(NSAttributedString(string: entry.question, attributes: [
                    .font: NSFont.systemFont(ofSize: 12, weight: .regular),
                    .foregroundColor: Palette.textSecondary,
                ]))
            }
            detailTextView.textStorage?.setAttributedString(attr)
        } else {
            detailTextView.string = ""
        }

        let total = store.history.count
        clearHistBtn.isEnabled = total > 0
        if let idx = histIdx {
            historyLabel.stringValue = "历史 \(idx + 1)/\(total)"
            prevBtn.isEnabled = idx + 1 < total
            nextBtn.isEnabled = true
            liveBtn.isToggled = false
        } else {
            let onlyLive = total == 1 && store.latest.status == "done" && store.history.first?.seq == store.latest.seq
            historyLabel.stringValue = total > 0 ? "共 \(total) 条" : "暂无历史"
            prevBtn.isEnabled = total > 0 && !onlyLive
            nextBtn.isEnabled = false
            liveBtn.isToggled = true
        }
        updateStatusMenuTitles()
    }

    private func updateStatusMenuTitles() {
        toggleVisibilityItem?.title = panel.isVisible ? "隐藏原生窗" : "显示原生窗"
        protectMenuItem?.state = sharingProtected ? .on : .off
        alwaysOnTopMenuItem?.state = alwaysOnTop ? .on : .off
    }

    // MARK: - 交互操作

    @objc private func toggleDisplayMode() {
        showDetailsMode.toggle()
        peekExpanded = false
        savePreferences()
        renderAll()
    }

    @objc private func togglePeek() {
        peekExpanded.toggle()
        renderAll()
    }

    @objc private func cycleFontScale() {
        fontScaleIndex = (fontScaleIndex + 1) % 3
        savePreferences()
        renderAll()
    }

    @objc private func cycleOpacity() {
        opacityIndex = (opacityIndex + 1) % opacitySteps.count
        panel.alphaValue = opacitySteps[opacityIndex]
        savePreferences()
        renderAll()
    }

    @objc private func copyDisplayedAnswer() {
        let (entry, _) = store.displayedEntry()
        guard !entry.answer.isEmpty else { return }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(entry.answer, forType: .string)
        copyBtn.title = "已复制"
        copyBtn.isToggled = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.1) { [weak self] in
            self?.copyBtn.title = "复制"
            self?.copyBtn.isToggled = false
        }
    }

    @objc private func viewOlderHistory() {
        let currentIdx = store.viewingHistorySeq.flatMap { seq in
            store.history.firstIndex(where: { $0.seq == seq })
        }
        let nextIdx: Int
        if let idx = currentIdx {
            nextIdx = idx + 1
        } else {
            // 如果最新展示的就是 history[0]，则直接看上一条 history[1]
            nextIdx = (store.latest.status == "done" && store.history.first?.seq == store.latest.seq && store.history.count > 1) ? 1 : 0
        }
        guard nextIdx < store.history.count else { return }
        store.viewingHistorySeq = store.history[nextIdx].seq
        peekExpanded = false
        renderAll()
    }

    @objc private func viewNewerHistory() {
        guard let seq = store.viewingHistorySeq,
              let idx = store.history.firstIndex(where: { $0.seq == seq }) else { return }
        if idx == 1 && store.latest.status == "done" && store.history.first?.seq == store.latest.seq {
            store.viewingHistorySeq = nil
        } else {
            store.viewingHistorySeq = idx > 0 ? store.history[idx - 1].seq : nil
        }
        peekExpanded = false
        renderAll()
    }

    @objc private func jumpToLive() {
        store.viewingHistorySeq = nil
        peekExpanded = false
        renderAll()
    }

    @objc private func clearAllHistory() {
        store.clearHistory()
        peekExpanded = false
        renderAll()
    }

    @objc private func toggleWindowVisibility() {
        if panel.isVisible {
            panel.orderOut(nil)
        } else {
            panel.orderFrontRegardless()
        }
        updateStatusMenuTitles()
    }

    @objc private func clearDisplay() {
        store.resetToIdle()
        peekExpanded = false
        renderAll()
    }

    @objc private func toggleSharingProtection() {
        sharingProtected.toggle()
        panel.sharingType = sharingProtected ? .none : .readOnly
        renderBadges()
        updateStatusMenuTitles()
    }

    @objc private func toggleAlwaysOnTop() {
        alwaysOnTop.toggle()
        panel.level = alwaysOnTop ? .floating : .normal
        updateStatusMenuTitles()
    }

    @objc private func resetWindowPosition() {
        panel.setFrame(defaultFrame(), display: true, animate: true)
        saveWindowFrame()
        if !panel.isVisible {
            panel.orderFrontRegardless()
            updateStatusMenuTitles()
        }
    }

    @objc private func quitApp() {
        NSApp.terminate(nil)
    }
}

// MARK: - 入口

private func resolvePort() -> UInt16 {
    if let raw = ProcessInfo.processInfo.environment["MAC_RECEIVER_PORT"],
       let parsed = UInt16(raw), parsed >= 1024 {
        return parsed
    }
    return defaultPort
}

let app = NSApplication.shared
private let controller = AppController(port: resolvePort())
app.delegate = controller
app.run()
