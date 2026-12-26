import Foundation

enum ServerStartResult {
    case ready
    case failed(String)
}

/// 仅管理本窗口组自己启动的 Node。复用已有服务时 process 始终为空。
final class ServerProcess {
    static let defaultPort = 8899
    let port: Int
    var baseURL: URL { URL(string: "http://127.0.0.1:\(port)/")! }
    var isProcessRunning: Bool { process?.isRunning ?? false }

    private var process: Process?
    private var completion: ((ServerStartResult) -> Void)?
    private var deadline = Date.distantFuture
    private let probes: URLSession

    private final class LocalProbe: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask,
                        willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                        completionHandler: @escaping (URLRequest?) -> Void) {
            completionHandler(nil)
        }
    }

    init(port: Int) {
        self.port = port
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForResource = 2
        config.waitsForConnectivity = false
        config.urlCredentialStorage = nil
        probes = URLSession(configuration: config, delegate: LocalProbe(), delegateQueue: .main)
    }

    func start(completion: @escaping (ServerStartResult) -> Void) {
        self.completion = completion
        probe()
    }

    private struct Health: Decodable {
        let ok: Bool
        let agent: String
        let status: String
        let version: String
        let capabilities: [String: Bool]

        // /api/health 的 ok 只描述当前 Agent。即使它离线，也要保留切换和重连入口。
        var isEasyTell: Bool {
            !agent.isEmpty && !version.isEmpty && !status.isEmpty && (ok || status == "disconnected")
        }
    }

    private func probe() {
        guard completion != nil else { return }
        let url = baseURL.appendingPathComponent("api/health")
        probes.dataTask(with: url) { [weak self] data, response, error in
            guard let self, self.completion != nil else { return }
            if (response as? HTTPURLResponse)?.statusCode == 200,
               let data, let health = try? JSONDecoder().decode(Health.self, from: data), health.isEasyTell {
                self.finish(.ready)
            } else if (error as? URLError)?.code != .cannotConnectToHost {
                self.finish(.failed("无法确认本机端口 \(self.port) 上的服务是 EasyTell。请检查端口占用情况。"))
            } else if self.process == nil {
                self.launch()
            } else if Date() >= self.deadline {
                self.finish(.failed("本机服务启动超时。请在项目目录运行 node server.js 查看原因。"))
            } else {
                self.scheduleProbe()
            }
        }.resume()
    }

    private func scheduleProbe() {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self] in self?.probe() }
    }

    private func launch() {
        guard let directory = ServerLocator.locate() else {
            finish(.failed("未找到本机 easytell-ui 项目。请从「设备」菜单指定本机项目目录，或切换到远程设备。"))
            return
        }
        var bins = NodeLocator.binDirectories()
        guard let node = NodeLocator.locate(in: bins) else {
            finish(.failed("未找到 Node.js。需要 Node.js 24 或更新版本，可用 EASYTELL_NODE 指定可执行文件路径。"))
            return
        }
        bins.insert(URL(fileURLWithPath: node).deletingLastPathComponent().path, at: 0)
        // 启用名单和每个 CLI 的路径由服务端读取，客户端不要求安装某个特定 Agent。
        var env = ProcessInfo.processInfo.environment
        env["PATH"] = bins.joined(separator: ":")
        env["EASYTELL_PORT"] = String(port)
        // LISTEN 优先于 HOST，旧前缀也会生效。自动启动时只允许本机连接。
        env["EASYTELL_HOST"] = "127.0.0.1"
        for prefix in ["EASYTELL_", "BATON_"] {
            env[prefix + "LISTEN"] = nil
            env[prefix + "SETUP_HOST"] = nil
        }

        let task = Process()
        task.executableURL = URL(fileURLWithPath: node)
        task.arguments = ["server.js"]
        task.currentDirectoryURL = directory
        task.environment = env
        task.standardInput = FileHandle.nullDevice
        task.standardOutput = FileHandle.nullDevice
        task.standardError = FileHandle.nullDevice
        task.terminationHandler = { [weak self] ended in
            DispatchQueue.main.async {
                self?.finish(.failed("本机服务启动失败（退出码 \(ended.terminationStatus)）。请确认 Node.js 版本至少为 24，并在项目目录运行 node server.js 查看原因。"))
            }
        }
        do {
            try task.run()
        } catch {
            finish(.failed("无法启动 Node.js。\(error.localizedDescription)"))
            return
        }
        process = task
        deadline = Date().addingTimeInterval(20)
        scheduleProbe()
    }

    private func finish(_ result: ServerStartResult) {
        guard let callback = completion else { return }
        completion = nil
        if case .failed = result { stopAndWait() }
        else { probes.finishTasksAndInvalidate() }
        callback(result)
    }

    func stopAndWait(timeout: TimeInterval = 8) {
        completion = nil
        probes.invalidateAndCancel()
        guard let process, process.isRunning else { return }
        // 给 server.js 时间关闭各 Agent 和连接。
        process.terminate()
        let limit = Date().addingTimeInterval(timeout)
        while process.isRunning && Date() < limit { usleep(100_000) }
        if process.isRunning { kill(process.processIdentifier, SIGKILL) }
    }
}
