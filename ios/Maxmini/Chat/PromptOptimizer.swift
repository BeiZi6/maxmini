import Foundation
import Observation

@MainActor
@Observable
final class PromptOptimizer {
    private(set) var isOptimizing = false
    private(set) var undoOriginal: String?
    private(set) var undoOptimized: String?
    var errorMessage: String?

    var canUndo: Bool { !isOptimizing && undoOriginal != nil }

    private var generation = 0
    private var task: Task<Void, Never>?

    func syncDraft(_ currentText: String) {
        if let expected = undoOptimized, currentText != expected {
            clearUndo()
        }
    }

    func clearUndo() {
        undoOriginal = nil
        undoOptimized = nil
    }

    func setDemoUndoState(originalDraft: String, optimizedDraft: String) {
        undoOriginal = originalDraft
        undoOptimized = optimizedDraft
    }

    func cancel(clearUndo: Bool = false) {
        task?.cancel()
        task = nil
        if isOptimizing {
            generation &+= 1
            isOptimizing = false
        }
        if clearUndo { self.clearUndo() }
    }

    func popUndo() -> String? {
        guard let original = undoOriginal else { return nil }
        clearUndo()
        return original
    }

    func toggleOptimize(
        draft: String,
        run: @escaping @Sendable (String) async throws -> String,
        currentText: @escaping @MainActor () -> String,
        apply: @escaping @MainActor (String) -> Void
    ) {
        if isOptimizing {
            cancel(clearUndo: false)
            return
        }
        let trimmed = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }

        task?.cancel()
        generation &+= 1
        let gen = generation
        isOptimizing = true
        errorMessage = nil
        clearUndo()

        let original = draft
        task = Task { [weak self] in
            do {
                let rewritten = try await run(original)
                guard let self, !Task.isCancelled, self.generation == gen else { return }
                self.isOptimizing = false
                self.task = nil
                guard currentText() == original else { return }
                let cleaned = rewritten.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !cleaned.isEmpty else { return }
                self.undoOriginal = original
                self.undoOptimized = cleaned
                apply(cleaned)
            } catch {
                guard let self, !Task.isCancelled, self.generation == gen else { return }
                self.isOptimizing = false
                self.task = nil
                self.errorMessage = error.localizedDescription
            }
        }
    }
}
