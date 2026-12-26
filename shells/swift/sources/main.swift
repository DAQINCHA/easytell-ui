import AppKit

// AppDelegate 管理设备连接和窗口。
let application = NSApplication.shared
let delegate = AppDelegate()
application.delegate = delegate
application.setActivationPolicy(.regular)
application.run()
