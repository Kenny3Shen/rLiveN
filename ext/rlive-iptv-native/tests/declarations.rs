//! `Iptv` 对 TSX 的真实声明。

fn declarations() -> String {
    nsh_core::element::declarations(&rlive_iptv_native::registry(), &[])
}

#[test]
fn iptv_methods_expose_the_page_and_preview_contracts() {
    let typescript = declarations();
    for line in [
        "loadPlaylist(sourceUrl: string): Promise<(IptvChannel)[]>;",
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
    ] {
        assert!(
            typescript.contains(line),
            "missing {line:?} in\n{typescript}"
        );
    }
}

#[test]
fn channel_fields_are_camel_case_and_keep_only_the_playback_headers() {
    let typescript = declarations();
    for line in [
        "id: string;",
        "name: string;",
        "group: string;",
        "url: string;",
        "logo?: string | null;",
        "protocol: PlaybackProtocol;",
        "userAgent?: string | null;",
        "referer?: string | null;",
    ] {
        assert!(
            typescript.contains(line),
            "missing {line:?} in\n{typescript}"
        );
    }
    assert!(
        !typescript.contains("headers:"),
        "headers must stay flattened in the NSH boundary:\n{typescript}"
    );
}

#[test]
fn availability_fields_match_the_existing_frontend_contract() {
    let typescript = declarations();
    for line in [
        "available: boolean;",
        "latencyMs: number;",
        "httpStatus?: number | null;",
        "message?: string | null;",
        "export type PlaybackProtocol = \"flv\" | \"hls\" | \"mpeg_ts\" | \"native\" | \"unknown\";",
    ] {
        assert!(
            typescript.contains(line),
            "missing {line:?} in\n{typescript}"
        );
    }
}

#[test]
fn favorite_library_fields_match_the_follow_contract() {
    let typescript = declarations();
    for line in [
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
fn every_export_is_documented() {
    assert_eq!(
        rlive_iptv_native::registry().undocumented(),
        Vec::<String>::new()
    );
}
