//! `History` 对 TSX 的真实声明。

/// 直接从当前 Rust registry 生成声明，不读取 `.nsh/types` 缓存。
fn declarations() -> String {
    nsh_core::element::declarations(&rlive_native::registry(), &[])
}

#[test]
fn history_methods_keep_the_existing_command_shape() {
    let typescript = declarations();
    for line in [
        "historyList(siteId?: string | null): Promise<(HistoryItem)[]>;",
        "historyAdd(item: HistoryItem): Promise<void>;",
        "historyRemove(siteId: string, roomId: string): Promise<void>;",
        "historyClear(): Promise<void>;",
        "videoHistoryList(): Promise<(VideoHistoryItem)[]>;",
        "videoHistoryRemove(kind: string, oid: string): Promise<void>;",
        "videoHistoryClear(): Promise<void>;",
        "danmakuSendHistoryList(siteId: string): Promise<(DanmakuSendHistoryItem)[]>;",
        "danmakuSendHistoryClear(siteId: string): Promise<void>;",
        "danmakuSendHistoryListAll(): Promise<(DanmakuSendHistoryItem)[]>;",
        "danmakuSendHistoryClearAll(): Promise<void>;",
    ] {
        assert!(
            typescript.contains(line),
            "missing {line:?} in\n{typescript}"
        );
    }
}

#[test]
fn danmaku_favorites_exposes_the_local_favorite_contract() {
    let typescript = declarations();
    for line in [
        "list(siteId: string): Promise<(DanmakuFavoriteItem)[]>;",
        "add(siteId: string, content: string): Promise<void>;",
        "remove(siteId: string, content: string): Promise<void>;",
        "export interface DanmakuFavoriteItem {",
        "siteId: string;",
        "content: string;",
        "addedAt: number;",
        "export declare const DanmakuFavorites: DanmakuFavoritesModule;",
    ] {
        assert!(
            typescript.contains(line),
            "missing {line:?} in\n{typescript}"
        );
    }
}

#[test]
fn live_danmaku_send_exposes_only_status_and_single_message_submission() {
    let typescript = declarations();
    for line in [
        "status(siteId: string): Promise<LiveDanmakuSendStatus>;",
        "send(siteId: string, roomId: string, message: string, roomTitle?: string | null, roomUserName?: string | null): Promise<void>;",
        "export interface LiveDanmakuSendStatus {",
        "available: boolean;",
        "message: string;",
        "export declare const LiveDanmakuSend: LiveDanmakuSendModule;",
    ] {
        assert!(
            typescript.contains(line),
            "missing {line:?} in\n{typescript}"
        );
    }
}

#[test]
fn database_creation_is_exposed_with_a_recomputed_target() {
    let typescript = declarations();
    for line in [
        "creationTarget(): Promise<string | null>;",
        "create(expectedPath: string): Promise<void>;",
        "export declare const Database: DatabaseModule;",
    ] {
        assert!(
            typescript.contains(line),
            "missing {line:?} in\n{typescript}"
        );
    }
}

#[test]
fn video_timeline_preview_exposes_the_sprite_index_contract() {
    let typescript = declarations();
    for line in [
        "timelinePreview(bvid: string, aid: string, cid: number): Promise<VideoTimelinePreview>;",
        "export interface VideoTimelinePreview {",
        "images: (string)[];",
        "times: (number)[];",
        "columns: number;",
        "rows: number;",
        "width: number;",
        "height: number;",
    ] {
        assert!(
            typescript.contains(line),
            "missing {line:?} in\n{typescript}"
        );
    }
}

#[test]
fn video_detail_exposes_description_spans() {
    let typescript = declarations();
    for line in [
        "descriptionSpans: (VideoDescriptionSpan)[];",
        "export interface VideoDescriptionSpan {",
        "url: string;",
    ] {
        assert!(
            typescript.contains(line),
            "missing {line:?} in\n{typescript}"
        );
    }
}

#[test]
fn video_player_meta_exposes_subtitles_and_chapters() {
    let typescript = declarations();
    for line in [
        "playerMeta(kind: string, id: string, partId?: string | null): Promise<VideoPlayerMeta>;",
        "export interface VideoPlayerMeta {",
        "subtitles: (VideoSubtitle)[];",
        "chapters: (VideoChapter)[];",
        "export interface VideoChapter {",
        "startTime: number;",
        "endTime: number;",
        "title: string;",
    ] {
        assert!(
            typescript.contains(line),
            "missing {line:?} in\n{typescript}"
        );
    }
}

#[test]
fn settings_exposes_typed_proxy_and_custom_playlist_addresses() {
    let typescript = declarations();
    for line in [
        "getProxySettings(): Promise<ProxySettings>;",
        "setProxySettings(mode: string, address?: string | null): Promise<void>;",
        "export interface ProxySettings {",
        "mode: string;",
        "address?: string | null;",
        "getIptvCustomM3uUrl(): Promise<string | null>;",
        "setIptvCustomM3uUrl(url?: string | null): Promise<void>;",
        "getIptvEntryVisible(): Promise<boolean>;",
        "setIptvEntryVisible(visible: boolean): Promise<boolean>;",
    ] {
        assert!(
            typescript.contains(line),
            "missing {line:?} in\n{typescript}"
        );
    }
}

#[test]
fn settings_exposes_theme_get_and_set() {
    let typescript = declarations();
    for line in [
        "getTheme(): Promise<string>;",
        "setTheme(theme: string): Promise<void>;",
        "getQualityLevel(): Promise<string>;",
        "setQualityLevel(qualityLevel: string): Promise<string>;",
        "getDisabledSiteIds(): Promise<(string)[]>;",
        "getLiveStartNotificationsEnabled(): Promise<boolean>;",
        "setLiveStartNotificationsEnabled(enabled: boolean): Promise<void>;",
        "getLiveSitePreferences(): Promise<LiveSitePreferences>;",
        "setDefaultLiveSite(siteId: string): Promise<void>;",
        "defaultSite: string;",
        "disabledSiteIds: (string)[];",
        "setSiteEnabled(siteId: string, enabled: boolean): Promise<(string)[]>;",
    ] {
        assert!(
            typescript.contains(line),
            "missing {line:?} in\n{typescript}"
        );
    }
}

#[test]
fn settings_exposes_the_danmaku_appearance_slice() {
    let typescript = declarations();
    for line in [
        "getDanmakuAppearance(): Promise<DanmakuAppearance>;",
        "setDanmakuAppearance(opacity: number, fontSize: number, speed: number, area: number, fontStroke: number): Promise<DanmakuAppearance>;",
        "export interface DanmakuAppearance {",
        "opacity: number;",
        "fontSize: number;",
        "speed: number;",
        "area: number;",
        "fontStroke: number;",
        "getDanmakuFilter(): Promise<DanmakuFilter>;",
        "setDanmakuFilter(filter: DanmakuFilter): Promise<DanmakuFilter>;",
        "export interface DanmakuFilter {",
        "superChatEnabled?: boolean | null;",
    ] {
        assert!(
            typescript.contains(line),
            "missing {line:?} in\n{typescript}"
        );
    }
}

#[test]
fn chat_exposes_optional_color_rich_spans_and_super_chat() {
    let typescript = declarations();
    for line in [
        "export interface LiveChatSpan {",
        "text?: string | null;",
        "imageUrl?: string | null;",
        "export interface LiveChatMessage {",
        "userName: string;",
        "text: string;",
        "color?: string | null;",
        "spans?: (LiveChatSpan)[] | null;",
        "superChat?: LiveSuperChatInfo | null;",
        "isSelf: boolean;",
        "ts: number;",
        "export interface LiveSuperChatInfo {",
        "id?: string | null;",
        "price?: number | null;",
        "backgroundColor?: string | null;",
        "backgroundBottomColor?: string | null;",
        "duration?: number | null;",
    ] {
        assert!(
            typescript.contains(line),
            "missing {line:?} in\n{typescript}"
        );
    }
}

#[test]
fn anchor_follows_exposes_the_shared_persistence_contract() {
    let typescript = declarations();
    for line in [
        "list(): Promise<(AnchorFollowItem)[]>;",
        "add(siteId: string, roomId: string, userName: string, face?: string | null, groupId?: string | null): Promise<void>;",
        "remove(siteId: string, roomId: string): Promise<void>;",
        "listTags(): Promise<(AnchorTagItem)[]>;",
        "saveTag(name: string, id?: string | null): Promise<AnchorTagItem>;",
        "removeTag(id: string): Promise<void>;",
        "setTags(siteId: string, roomId: string, tagIds: (string)[]): Promise<void>;",
        "refreshStatuses(): Promise<AnchorFollowRefreshStatus>;",
        "pollLiveStarts(): Promise<AnchorFollowRefreshStatus>;",
        "export interface AnchorFollowItem {",
        "siteId: string;",
        "roomId: string;",
        "userName: string;",
        "face: string;",
        "tagIds: (string)[];",
        "export interface AnchorFollowRefreshStatus {",
        "attempted: number;",
        "refreshed: number;",
        "started: (AnchorFollowLiveStarted)[];",
        "export interface AnchorFollowLiveStarted {",
        "siteId: string;",
        "roomId: string;",
        "userName: string;",
        "export interface AnchorTagItem {",
        "id: string;",
        "name: string;",
        "export declare const AnchorFollows: AnchorFollowsModule;",
    ] {
        assert!(
            typescript.contains(line),
            "missing {line:?} in\n{typescript}"
        );
    }
}

#[test]
fn live_bridge_exposes_categories_searches_and_local_playback_only() {
    let typescript = declarations();
    for line in [
        "categories(siteId: string): Promise<(LiveCategory)[]>;",
        "categoryRooms(siteId: string, category: LiveSubCategory, page: number): Promise<LiveRoomPage>;",
        "browse(siteId: string, page: number, keyword?: string | null): Promise<LiveRoomPage>;",
        "lookupRoom(siteId: string, roomId: string): Promise<LiveRoomItem>;",
        "prepareRoom(siteId: string, roomId: string): Promise<LivePreparedRoom>;",
        "playPreparedRoom(playbackToken: string, requireRelay?: boolean | null): Promise<LiveRoomSession>;",
        "discardPreparedRoom(playbackToken: string): void;",
        "openRoom(siteId: string, roomId: string, quality?: string | null, sourceId?: string | null, preferFmp4?: boolean | null, route?: LivePlaybackRoute | null, sourceMenu?: (LiveRoomSource)[] | null): Promise<LiveRoomSession>;",
        r#"export type LivePlaybackRoute = "preferDirect" | "directHls" | "switchDirect" | "relayHls" | "relay";"#,
        r#"export type LiveDirectProtocol = "flv" | "hls";"#,
        "closeRoom(playbackUrl: string): void;",
        "liveSegmentStartMs(playbackUrl: string, sinceMs: number): number | null;",
        "liveRemuxTimeMs(playbackUrl: string, sinceMs: number, elapsedMs: number): number | null;",
        "liveRemuxAheadMs(playbackUrl: string, sinceMs: number, elapsedMs: number): number | null;",
        "export interface LivePreparedRoom {",
        "export interface LiveRoomSource {",
        "children: (LiveSubCategory)[];",
        "parentId: string;",
        "liveStatus?: boolean | null;",
        "userAvatar?: string | null;",
        "roomUrl?: string | null;",
        "playbackToken?: string | null;",
        "sources: (LiveRoomSource)[];",
        "selectedSourceId?: string | null;",
        "directProtocol?: LiveDirectProtocol | null;",
        "directHlsSourcePinned?: boolean | null;",
        "retryDirectOnQuality?: boolean | null;",
        "hlsSourceId?: string | null;",
        "playbackUrl?: string | null;",
    ] {
        assert!(
            typescript.contains(line),
            "missing {line:?} in\n{typescript}"
        );
    }
    let interface = |name: &str| {
        let (_, declaration) = typescript
            .split_once(&format!("export interface {name} {{"))
            .unwrap_or_else(|| panic!("缺少 {name} 声明"));
        declaration.split_once('}').unwrap().0
    };
    assert!(!interface("LivePreparedRoom").contains("playbackUrl"));
    assert!(
        interface("LiveRoomItem").contains("roomUrl?: string | null;"),
        "LiveRoomItem 缺少 roomUrl，声明为\n{typescript}"
    );
    let recording = interface("LiveRecordingRequest");
    assert!(recording.contains("sourceId?: string | null;"));
    assert!(!recording.contains("rememberedIndex"));
    for name in [
        "LiveModule",
        "LiveCategory",
        "LiveSubCategory",
        "LiveRoomPage",
        "LiveRecordingRequest",
        "LivePreparedRoom",
        "LiveRoomItem",
        "LiveRoomSource",
        "LiveRoomSession",
    ] {
        for field in interface(name).lines().map(str::trim_start) {
            if field.starts_with(['/', '*'])
                || (name == "LiveSubCategory" && field == "pic?: string | null;")
            {
                continue;
            }
            let field = field.to_ascii_lowercase().replace("?:", ":");
            for private in [
                "raw:",
                "headers:",
                "pic:",
                "cookie",
                "authorization",
                "upstream",
            ] {
                assert!(!field.contains(private), "{name} 声明含 {private}");
            }
        }
    }
}

#[test]
fn iptv_methods_expose_the_page_and_preview_contracts() {
    let typescript = declarations();
    for line in [
        "loadPlaylist(sourceUrl: string, forceRefresh?: boolean | null): Promise<(IptvChannel)[]>;",
        "checkChannels(checks: (IptvChannelCheck)[]): Promise<(IptvChannelAvailability)[]>;",
        "openPreview(channel: IptvChannelCheck, protocol: PlaybackProtocol): Promise<string>;",
        "closePreview(localUrl: string): void;",
        "listFavorites(sourceId: string): Promise<(IptvChannel)[]>;",
        "addFavorite(sourceId: string, channel: IptvChannel): Promise<void>;",
        "removeFavorite(sourceId: string, channelUrl: string): Promise<void>;",
        "listFavoriteLibrary(): Promise<IptvFavoriteLibrary>;",
        "saveFavoriteGroup(name: string, id?: string | null): Promise<IptvFavoriteGroup>;",
        "removeFavoriteGroup(id: string): Promise<void>;",
        "setFavoriteGroup(sourceId: string, channelUrl: string, groupId?: string | null): Promise<void>;",
        "export declare const Iptv: IptvModule;",
    ] {
        assert!(
            typescript.contains(line),
            "missing {line:?} in\n{typescript}"
        );
    }
}

#[test]
fn iptv_channel_availability_and_favorite_library_contracts_stay_flattened() {
    let typescript = declarations();
    for line in [
        "export interface IptvChannel {",
        "logo?: string | null;",
        "protocol: PlaybackProtocol;",
        "userAgent?: string | null;",
        "referer?: string | null;",
        "available: boolean;",
        "latencyMs: number;",
        "httpStatus?: number | null;",
        "message?: string | null;",
        "export type PlaybackProtocol = \"flv\" | \"hls\" | \"mpeg_ts\" | \"native\" | \"unknown\";",
        "export interface IptvFavoriteLibrary {",
        "favorites: (IptvFavoriteEntry)[];",
        "groups: (IptvFavoriteGroup)[];",
        "export interface IptvFavoriteEntry {",
        "sourceId: string;",
        "favoriteGroupId?: string | null;",
        "updatedAt: number;",
        "channel: IptvChannel;",
        "export interface IptvFavoriteGroup {",
    ] {
        assert!(
            typescript.contains(line),
            "missing {line:?} in\n{typescript}"
        );
    }
}

#[test]
fn records_use_camel_case_fields_and_every_export_is_documented() {
    let typescript = declarations();
    for line in [
        "siteId: string;",
        "roomId: string;",
        "userName: string;",
        "watchedAt: number;",
        "partTitle: string;",
        "roomUserName: string;",
        "sentAt: number;",
    ] {
        assert!(
            typescript.contains(line),
            "missing {line:?} in\n{typescript}"
        );
    }
    assert_eq!(
        rlive_native::registry().undocumented(),
        Vec::<String>::new()
    );
}
