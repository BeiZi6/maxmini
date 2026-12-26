import SwiftUI
import UIKit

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

struct MarkdownPasteTextView: UIViewRepresentable {
    @Binding var text: String
    @Binding var isFocused: Bool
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
        tv.returnKeyType = .default
        tv.accessibilityIdentifier = "chat.composer.input"
        tv.accessibilityLabel = placeholder
        tv.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        tv.text = text
        return tv
    }

    func updateUIView(_ uiView: MarkdownPasteUITextView, context: Context) {
        context.coordinator.parent = self
        if uiView.markedTextRange == nil && uiView.text != text {
            uiView.text = text
        }
        uiView.accessibilityLabel = placeholder

        if !isFocused && uiView.isFirstResponder {
            uiView.resignFirstResponder()
        } else if isFocused && !uiView.isFirstResponder && uiView.window != nil {
            uiView.becomeFirstResponder()
        }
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

        func textViewDidBeginEditing(_ textView: UITextView) {
            if !parent.isFocused {
                parent.isFocused = true
            }
        }

        func textViewDidEndEditing(_ textView: UITextView) {
            if parent.isFocused {
                parent.isFocused = false
            }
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

struct ChatCanvasKeyboardDismissInstaller: UIViewRepresentable {
    let onDismiss: () -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(onDismiss: onDismiss)
    }

    func makeUIView(context: Context) -> UIView {
        let view = UIView(frame: .zero)
        view.backgroundColor = .clear
        view.isUserInteractionEnabled = false
        let coordinator = context.coordinator
        DispatchQueue.main.async { [weak view] in
            if let view { coordinator.installIfNeeded(from: view) }
        }
        return view
    }

    func updateUIView(_ uiView: UIView, context: Context) {
        context.coordinator.onDismiss = onDismiss
        let coordinator = context.coordinator
        DispatchQueue.main.async { [weak uiView] in
            if let uiView { coordinator.installIfNeeded(from: uiView) }
        }
    }

    static func dismantleUIView(_ uiView: UIView, coordinator: Coordinator) {
        coordinator.uninstall()
    }

    @MainActor
    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var onDismiss: () -> Void
        private weak var attachedScrollView: UIScrollView?
        private weak var tapRecognizer: UITapGestureRecognizer?

        init(onDismiss: @escaping () -> Void) {
            self.onDismiss = onDismiss
        }

        func uninstall() {
            if let tapRecognizer { attachedScrollView?.removeGestureRecognizer(tapRecognizer) }
            attachedScrollView = nil
            tapRecognizer = nil
        }

        func installIfNeeded(from anchor: UIView) {
            guard let target = findEnclosingScrollView(from: anchor) else { return }
            if attachedScrollView === target, tapRecognizer != nil {
                return
            }
            if let prev = attachedScrollView, let rec = tapRecognizer {
                prev.removeGestureRecognizer(rec)
            }
            let tap = UITapGestureRecognizer(target: self, action: #selector(handleCanvasTap))
            tap.cancelsTouchesInView = false
            tap.delaysTouchesBegan = false
            tap.requiresExclusiveTouchType = false
            tap.delegate = self
            target.addGestureRecognizer(tap)
            attachedScrollView = target
            tapRecognizer = tap
        }

        private func findEnclosingScrollView(from view: UIView) -> UIScrollView? {
            var current: UIView? = view.superview
            while let node = current {
                if let sv = node as? UIScrollView {
                    return sv
                }
                current = node.superview
            }
            return nil
        }

        @objc private func handleCanvasTap() {
            onDismiss()
            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        }

        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer) -> Bool {
            true
        }

        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            var node: UIView? = touch.view
            while let v = node {
                if v is UIControl || (v as? UITextView)?.isEditable == true {
                    return false
                }
                if let sv = v as? UIScrollView, sv !== attachedScrollView, sv.contentSize.width > sv.bounds.width + 4 {
                    return false
                }
                let cls = NSStringFromClass(type(of: v))
                if cls.contains("Selection") || cls.contains("Loupe") || cls.contains("Grabber") {
                    return false
                }
                node = v.superview
            }
            return true
        }
    }
}
