import SwiftUI

/// Compatibility wrapper preserving `VoiceInputSheet` symbol while hosting the
/// B-version dot-matrix mountain wave + particle voice capsule.
struct VoiceInputSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss

    let onInsertText: (String) -> Void

    var body: some View {
        VStack {
            Spacer(minLength: 0)
            VoiceDotWaveCapsuleView(
                triggerOrigin: .composerVoice,
                onInsertText: { text in
                    onInsertText(text)
                },
                onSendText: { text in
                    onInsertText(text)
                },
                onDismiss: {
                    store.showVoiceInputSheet = false
                    dismiss()
                }
            )
            .environment(store)
            .padding(.horizontal, Theme.Spacing.gutter)
            .padding(.bottom, 20)
        }
        .presentationDetents([.height(220)])
        .presentationBackground(.clear)
    }
}
