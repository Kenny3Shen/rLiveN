use nsh_core::prelude::*;
use unicode_segmentation::UnicodeSegmentation;

/// 按 Unicode 扩展字素簇拆分界面文本。
#[module]
pub struct Unicode;

#[module]
impl Unicode {
    /// 保留组合字符、旗帜和 emoji 家族等不可拆分单位。
    pub fn graphemes(value: String) -> Vec<String> {
        value.graphemes(true).map(str::to_owned).collect()
    }
}
