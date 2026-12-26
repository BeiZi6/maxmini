import CoreSpotlight
import Foundation
import UniformTypeIdentifiers

/// Indexes real Sunny Workbench Spaces & Artifacts into iOS Spotlight for instant launch.
/// Cleared completely when the user unpairs the host (zero residual local index).
enum SunnySpotlightIndexer {
    static let domainIdentifier = "app.maxmini.workbench"

    static func index(workbench: WorkbenchSnapshotDTO, artifacts: [ArtifactRecordDTO]) {
        guard !ProcessInfo.processInfo.arguments.contains("--ui-audit-fixture") else { return }
        var items: [CSSearchableItem] = []

        for sp in workbench.inProgressSpaces {
            let attr = CSSearchableItemAttributeSet(contentType: .text)
            attr.title = sp.name
            attr.contentDescription = sp.latestProgress.isEmpty ? sp.goal : sp.latestProgress
            attr.keywords = ["Sunny", "工作台", sp.name] + sp.activeTasks.map(\.title)
            items.append(
                CSSearchableItem(
                    uniqueIdentifier: "maxmini://space/\(sp.spaceId)",
                    domainIdentifier: domainIdentifier,
                    attributeSet: attr
                )
            )
        }

        for sp in workbench.inactiveSpaces {
            let attr = CSSearchableItemAttributeSet(contentType: .text)
            attr.title = sp.name
            attr.contentDescription = sp.latestProgress
            attr.keywords = ["Sunny", sp.name]
            items.append(
                CSSearchableItem(
                    uniqueIdentifier: "maxmini://space/\(sp.spaceId)",
                    domainIdentifier: domainIdentifier,
                    attributeSet: attr
                )
            )
        }

        for art in artifacts.prefix(40) {
            let attr = CSSearchableItemAttributeSet(contentType: .data)
            attr.title = art.name
            attr.contentDescription = "Sunny 交付物 · \(art.path)"
            attr.keywords = ["Sunny", "交付物", art.name]
            items.append(
                CSSearchableItem(
                    uniqueIdentifier: "maxmini://artifact/\(art.id)",
                    domainIdentifier: domainIdentifier,
                    attributeSet: attr
                )
            )
        }

        CSSearchableIndex.default().deleteSearchableItems(withDomainIdentifiers: [domainIdentifier]) { _ in
            guard !items.isEmpty else { return }
            CSSearchableIndex.default().indexSearchableItems(items) { _ in }
        }
    }

    static func clearAll() {
        CSSearchableIndex.default().deleteSearchableItems(withDomainIdentifiers: [domainIdentifier]) { _ in }
    }
}
