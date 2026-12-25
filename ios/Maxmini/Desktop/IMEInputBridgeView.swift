import SwiftUI
import UIKit

/// Local Chinese IME Pre-Edit Slot for Soft Keyboard Input.
/// Holds iOS Pinyin/Shuangpin/Handwriting/Dictation markedTextRange locally so intermediate Latin
/// letters are NEVER leaked to the remote Windows/macOS host; commits the final UTF-8 string
/// atomically via `text_commit` (SendInput KEYEVENTF_UNICODE) the instant candidate selection finishes.
struct IMEInputBridgeView: UIViewRepresentable {
    @Binding var isFocused: Bool
    @Binding var isComposing: Bool
    let placeholder: String
    let onCommitText: (String) -> Void
    let onSpecialKey: (String) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(parent: self)
    }

    func makeUIView(context: Context) -> MaxminiIMETextField {
        let field = MaxminiIMETextField()
        field.delegate = context.coordinator
        field.placeholder = placeholder
        field.textColor = UIColor.white.withAlphaComponent(0.94)
        field.tintColor = UIColor(red: 0.22, green: 0.74, blue: 0.97, alpha: 1)
        field.font = UIFont.systemFont(ofSize: 14, weight: .medium)
        field.autocorrectionType = .yes
        field.autocapitalizationType = .none
        field.spellCheckingType = .no
        field.returnKeyType = .send
        field.keyboardAppearance = .dark
        field.attributedPlaceholder = NSAttributedString(
            string: placeholder,
            attributes: [.foregroundColor: UIColor.white.withAlphaComponent(0.45)]
        )
        field.onEmptyBackspace = { [weak coord = context.coordinator] in
            coord?.parent.onSpecialKey("Backspace")
        }
        field.addTarget(context.coordinator, action: #selector(Coordinator.editingChanged(_:)), for: .editingChanged)
        return field
    }

    func updateUIView(_ uiView: MaxminiIMETextField, context: Context) {
        context.coordinator.parent = self
        if isFocused && !uiView.isFirstResponder {
            uiView.becomeFirstResponder()
        } else if !isFocused && uiView.isFirstResponder {
            uiView.resignFirstResponder()
        }
    }

    @MainActor
    final class Coordinator: NSObject, UITextFieldDelegate {
        var parent: IMEInputBridgeView

        init(parent: IMEInputBridgeView) {
            self.parent = parent
        }

        @objc func editingChanged(_ textField: UITextField) {
            let composing = (textField.markedTextRange != nil)
            if parent.isComposing != composing {
                parent.isComposing = composing
            }
            // Strictly withhold intermediate marked text during Chinese IME composition.
            guard !composing else { return }
            guard let committed = textField.text, !committed.isEmpty else { return }
            textField.text = ""
            parent.onCommitText(committed)
        }

        func textFieldDidBeginEditing(_ textField: UITextField) {
            if !parent.isFocused {
                parent.isFocused = true
            }
        }

        func textFieldDidEndEditing(_ textField: UITextField) {
            if parent.isFocused {
                parent.isFocused = false
            }
            if parent.isComposing {
                parent.isComposing = false
            }
        }

        func textFieldShouldReturn(_ textField: UITextField) -> Bool {
            if textField.markedTextRange == nil, let text = textField.text, !text.isEmpty {
                textField.text = ""
                parent.onCommitText(text)
            } else if textField.markedTextRange == nil {
                parent.onSpecialKey("Enter")
            }
            return false
        }
    }
}

final class MaxminiIMETextField: UITextField {
    var onEmptyBackspace: (@MainActor () -> Void)?

    override func deleteBackward() {
        let wasEmpty = (text ?? "").isEmpty && markedTextRange == nil
        super.deleteBackward()
        if wasEmpty {
            onEmptyBackspace?()
        }
    }
}
