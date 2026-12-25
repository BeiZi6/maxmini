import SwiftUI
import UIKit

/// UITextView subclass that intercepts paste commands so rich clipboard payloads
/// (`public.html` / `public.rtf`) convert losslessly into clean GFM Markdown while
/// plain Markdown text retains all newlines and syntax verbatim.
final class MarkdownPasteUITextView: UITextView {
    var onMarkdownPaste: ((String) -> Void)?

    override func paste(_ sender: Any?) {
        if let md = MarkdownClipboardConverter.markdownFromPasteboard(.general) {
            insertText(md)
            onMarkdownPaste?(md)
            return
        }
        super.paste(sender)
    }
}

/// Auto-growing (1...5 lines) transparent SwiftUI wrapper around `MarkdownPasteUITextView`.
/// Uses iOS 26 `sizeThatFits(_:uiView:context:)` so the enclosing Liquid Glass composer pill
/// expands smoothly with zero inner box or corner-radius conflict.
struct MarkdownPasteTextView: UIViewRepresentable {
    @Binding var text: String
    let placeholder: String
    var minLines: Int = 1
    var maxLines: Int = 5
    var onTextChange: ((String) -> Void)? = nil

    func makeCoordinator() -> Coordinator {
        Coordinator(parent: self)
    }

    func makeUIView(context: Context) -> MarkdownPasteUITextView {
        let tv = MarkdownPasteUITextView()
        tv.delegate = context.coordinator
        tv.backgroundColor = .clear
        tv.isOpaque = false
        tv.font = UIFont.preferredFont(forTextStyle: .body)
        tv.adjustsFontForContentSizeCategory = true
        tv.textColor = UIColor { traits in
            UIColor(hex: traits.userInterfaceStyle == .dark ? 0xededf1 : 0x1c1c21)
        }
        tv.tintColor = UIColor { traits in
            UIColor(hex: traits.userInterfaceStyle == .dark ? 0xc6c8ce : 0x45474e)
        }
        tv.textContainerInset = UIEdgeInsets(top: 6, left: 2, bottom: 6, right: 2)
        tv.textContainer.lineFragmentPadding = 4
        tv.isScrollEnabled = false
        tv.showsVerticalScrollIndicator = false
        tv.showsHorizontalScrollIndicator = false
        tv.keyboardDismissMode = .interactive
        tv.returnKeyType = .default
        tv.accessibilityIdentifier = "chat.composer.input"
        tv.accessibilityLabel = placeholder
        tv.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        tv.text = text
        return tv
    }

    func updateUIView(_ uiView: MarkdownPasteUITextView, context: Context) {
        context.coordinator.parent = self
        if uiView.text != text {
            uiView.text = text
        }
        uiView.accessibilityLabel = placeholder
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: MarkdownPasteUITextView, context: Context) -> CGSize? {
        let fallbackWidth = (uiView.window?.windowScene?.screen.bounds.width ?? 360) - 56
        let width = max(proposal.width ?? fallbackWidth, 80)
        let font = uiView.font ?? UIFont.preferredFont(forTextStyle: .body)
        let lineHeight = font.lineHeight
        let insets = uiView.textContainerInset.top + uiView.textContainerInset.bottom
        let minHeight = ceil(lineHeight * CGFloat(max(minLines, 1)) + insets)
        let maxHeight = ceil(lineHeight * CGFloat(max(maxLines, minLines)) + insets)

        let fitting = uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
        let clampedHeight = min(max(ceil(fitting.height), minHeight), maxHeight)
        let shouldScroll = fitting.height > maxHeight + 1.0
        if uiView.isScrollEnabled != shouldScroll {
            uiView.isScrollEnabled = shouldScroll
        }
        return CGSize(width: width, height: clampedHeight)
    }

    @MainActor
    final class Coordinator: NSObject, UITextViewDelegate {
        var parent: MarkdownPasteTextView

        init(parent: MarkdownPasteTextView) {
            self.parent = parent
        }

        func textViewDidChange(_ textView: UITextView) {
            let updated = textView.text ?? ""
            if parent.text != updated {
                parent.text = updated
            }
            parent.onTextChange?(updated)
        }
    }
}
