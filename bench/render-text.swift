// Renders a text file into a tall PNG that looks like code in a dark editor.
//   render-text <text file> <width> <font size> <output.png>

import AppKit

let arguments = CommandLine.arguments
guard arguments.count == 5, let width = Int(arguments[2]), let fontSize = Double(arguments[3]) else {
    fputs("Usage: render-text <text file> <width> <font size> <output.png>\n", stderr)
    exit(1)
}

let text = try String(contentsOfFile: arguments[1], encoding: .utf8)
let style = NSMutableParagraphStyle()
style.lineSpacing = fontSize * 0.35
let attributes: [NSAttributedString.Key: Any] = [
    .font: NSFont(name: "Menlo", size: fontSize)!,
    .foregroundColor: NSColor(red: 0.85, green: 0.87, blue: 0.91, alpha: 1),
    .paragraphStyle: style,
]
let string = NSAttributedString(string: text, attributes: attributes)
let margin = 40.0
let bounds = string.boundingRect(
    with: NSSize(width: Double(width) - 2 * margin, height: .greatestFiniteMagnitude),
    options: [.usesLineFragmentOrigin])
let height = Int(bounds.height + 2 * margin) & ~1

let bitmap = NSBitmapImageRep(
    bitmapDataPlanes: nil, pixelsWide: width, pixelsHigh: height, bitsPerSample: 8, samplesPerPixel: 4,
    hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
NSColor(red: 0.118, green: 0.133, blue: 0.165, alpha: 1).setFill()
NSRect(x: 0, y: 0, width: width, height: height).fill()
string.draw(with: NSRect(x: margin, y: margin, width: Double(width) - 2 * margin, height: bounds.height),
            options: [.usesLineFragmentOrigin])
NSGraphicsContext.current = nil

try bitmap.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: arguments[4]))
