#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"

if [[ "$(uname -s)" != Darwin ]] || ! xcrun --find swiftc >/dev/null 2>&1; then
  echo "请在装有 Xcode 或 Command Line Tools 的 Mac 上编译。" >&2
  exit 1
fi

# 在系统临时目录签名，避免 iCloud 给构建中的文件添加 Finder 属性。
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
app="EasyTell.app"
bundle="$tmp/$app"
resources="$bundle/Contents/Resources"
icons="$tmp/AppIcon.iconset"
mkdir -p "$bundle/Contents/MacOS" "$resources" "$icons"
cp -X Info.plist "$bundle/Contents/"
cp -X resources/shell.js resources/shell.css ../../LICENSE "$resources/"

echo "编译 EasyTell…"
xcrun swiftc -O -swift-version 5 -target "$(uname -m)-apple-macosx13.0" \
  -o "$bundle/Contents/MacOS/EasyTell" sources/*.swift

# 从 EasyTell 的安装图标生成各档 Dock 图标，统一留边和圆角。
xcrun swift - ../../public/assets/icons/easytell-512.png "$icons" <<'SWIFT'
import AppKit

let input = URL(fileURLWithPath: CommandLine.arguments[1])
let output = URL(fileURLWithPath: CommandLine.arguments[2])
guard let image = NSBitmapImageRep(data: try Data(contentsOf: input))?.cgImage else {
    throw CocoaError(.fileReadCorruptFile)
}
let tile = CGRect(x: 100, y: 100, width: 824, height: 824)
let mask = CGPath(roundedRect: tile, cornerWidth: 185, cornerHeight: 185, transform: nil)
for size in [16, 32, 128, 256, 512] {
    for scale in [1, 2] {
        let pixels = size * scale
        guard let context = CGContext(data: nil, width: pixels, height: pixels, bitsPerComponent: 8,
                                      bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
                                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else {
            throw CocoaError(.fileWriteUnknown)
        }
        let factor = CGFloat(pixels) / 1024
        context.scaleBy(x: factor, y: factor)
        context.addPath(mask)
        context.clip()
        context.interpolationQuality = .high
        context.draw(image, in: tile)
        guard let icon = context.makeImage(),
              let data = NSBitmapImageRep(cgImage: icon).representation(using: .png, properties: [:]) else {
            throw CocoaError(.fileWriteUnknown)
        }
        let suffix = scale == 2 ? "@2x" : ""
        try data.write(to: output.appendingPathComponent("icon_\(size)x\(size)\(suffix).png"))
    }
}
SWIFT
iconutil -c icns "$icons" -o "$resources/AppIcon.icns"

codesign --force --sign - "$bundle"
mkdir -p build
output="build/$app"
ditto "$bundle" "$output"

# ditto 合并到已有目录时会保留旧属性。只清理成品中影响签名校验的两项，不跟随符号链接。
xattr -drs com.apple.ResourceFork "$output"
xattr -drs com.apple.FinderInfo "$output"
codesign --verify --strict "$output"
echo "已生成 shells/swift/$output"
