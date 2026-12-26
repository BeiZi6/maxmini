import SwiftUI
import WidgetKit

struct SunnyWidgetEntry: TimelineEntry {
    let date: Date
    let snapshot: SunnyWidgetSnapshot
}

struct SunnyWorkbenchProvider: TimelineProvider {
    func placeholder(in context: Context) -> SunnyWidgetEntry {
        SunnyWidgetEntry(date: .now, snapshot: .fallback)
    }

    func getSnapshot(in context: Context, completion: @escaping (SunnyWidgetEntry) -> Void) {
        completion(SunnyWidgetEntry(date: .now, snapshot: SharedWidgetStore.load()))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<SunnyWidgetEntry>) -> Void) {
        let entry = SunnyWidgetEntry(date: .now, snapshot: SharedWidgetStore.load())
        let refresh = Calendar.current.date(byAdding: .minute, value: 15, to: .now) ?? .now.addingTimeInterval(900)
        completion(Timeline(entries: [entry], policy: .after(refresh)))
    }
}

struct SunnyWorkbenchWidget: Widget {
    let kind: String = "SunnyWorkbenchWidget"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: SunnyWorkbenchProvider()) { entry in
            SunnyWorkbenchWidgetView(entry: entry)
                .widgetURL(URL(string: entry.snapshot.deepLinkURL))
        }
        .configurationDisplayName("Sunny 工作台")
        .description("在锁屏或主屏快速查看 Sunny 当前推进事项与额度摘要。")
        .supportedFamilies([.accessoryCircular, .accessoryRectangular, .systemSmall, .systemMedium])
    }
}

private struct SunnyWorkbenchWidgetView: View {
    let entry: SunnyWidgetEntry
    @Environment(\.widgetFamily) private var family
    @Environment(\.colorScheme) private var colorScheme

    private var snap: SunnyWidgetSnapshot { entry.snapshot }

    var body: some View {
        switch family {
        case .accessoryCircular:
            ZStack {
                AccessoryWidgetBackground()
                VStack(spacing: 2) {
                    Image("SunnyIslandIcon")
                        .renderingMode(.template)
                        .resizable()
                        .scaledToFit()
                        .frame(width: 20, height: 20)
                    if snap.runningTaskCount > 0 {
                        Text("\(snap.runningTaskCount)")
                            .font(.system(size: 10, weight: .bold))
                            .monospacedDigit()
                    }
                }
            }
            .containerBackground(.clear, for: .widget)

        case .accessoryRectangular:
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 4) {
                    Image("SunnyIslandIcon")
                        .renderingMode(.template)
                        .resizable()
                        .scaledToFit()
                        .frame(width: 13, height: 13)
                    Text(snap.topItemName)
                        .font(.system(size: 12.5, weight: .semibold))
                        .lineLimit(1)
                }
                Text(snap.latestSummary)
                    .font(.system(size: 11.5))
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .containerBackground(.clear, for: .widget)

        default:
            homeScreenCard
        }
    }

    private var homeScreenCard: some View {
        let bg = colorScheme == .dark
            ? Color(red: 0.102, green: 0.102, blue: 0.118)
            : Color.white
        let fg = colorScheme == .dark
            ? Color(red: 0.93, green: 0.93, blue: 0.95)
            : Color(red: 0.11, green: 0.11, blue: 0.13)
        let muted = colorScheme == .dark
            ? Color(red: 0.56, green: 0.56, blue: 0.60)
            : Color(red: 0.45, green: 0.45, blue: 0.49)
        let sage = Color(red: 0.48, green: 0.65, blue: 0.57)

        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                Image("SunnyControlIcon")
                    .renderingMode(.template)
                    .resizable()
                    .scaledToFit()
                    .frame(width: 16, height: 16)
                    .foregroundStyle(fg)
                Text("Sunny")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(fg)
                Spacer(minLength: 4)
                Circle()
                    .fill(snap.isConnected ? sage : muted)
                    .frame(width: 6, height: 6)
                if !snap.hostName.isEmpty && family == .systemMedium {
                    Text(snap.hostName)
                        .font(.system(size: 11))
                        .foregroundStyle(muted)
                        .lineLimit(1)
                }
            }

            VStack(alignment: .leading, spacing: 3) {
                Text(snap.topItemName)
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(fg)
                    .lineLimit(1)
                Text(snap.latestSummary)
                    .font(.system(size: 12))
                    .foregroundStyle(muted)
                    .lineLimit(family == .systemMedium ? 2 : 3)
            }

            Spacer(minLength: 0)

            HStack(spacing: 8) {
                if snap.runningTaskCount > 0 {
                    Text("\(snap.runningTaskCount) 运行中")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(sage)
                } else {
                    Text(snap.isConnected ? "待命" : "轻点连接")
                        .font(.system(size: 11))
                        .foregroundStyle(muted)
                }
                Spacer(minLength: 4)
                if let rem = snap.quotaRemainingPercent {
                    Text(String(format: "余 %.0f%%", rem))
                        .font(.system(size: 11, weight: .medium))
                        .monospacedDigit()
                        .foregroundStyle(muted)
                } else if let tok = snap.todayTokensLabel {
                    Text(tok)
                        .font(.system(size: 11, weight: .medium))
                        .monospacedDigit()
                        .foregroundStyle(muted)
                }
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .containerBackground(bg, for: .widget)
    }
}
