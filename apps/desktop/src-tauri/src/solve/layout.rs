use crate::matcher::{normalize_question_type, MappedOptionDetail, PageOption, PageQuestion};
use crate::ocr::OcrLine;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::sync::OnceLock;

pub const FRONTEND_CALIBRATION: &str = "【前端考纲范围】
HTML5语义化与script加载(defer/async/module)、CSS盒模型/定位/BFC/Flex/Grid/层叠上下文、JS核心(数据类型/作用域/变量提升与TDZ/闭包/原型链/this/深浅拷贝)、ES6+与异步(Promise/事件循环)、DOM事件流与委托、浏览器渲染与网络(DNS/TCP/UDP/CORS)、HTTP状态码/强协商缓存/鉴权、Vue2&Vue3(Proxy/Composition API/slot插槽/生命周期/Vue Router/Diff)、React Hooks(useState/useEffect/useRef)、工程化(Webpack/Vite/TS/性能优化)、前端安全(XSS/CSRF/CSP)。

【高频易错判分口径】
1. 严格区分标准版本：“ES6新增”仅指ES2015（Symbol、Set、Map等），不包含ES2020的BigInt。
2. 变量提升口径：let 和 const 存在变量提升，但不会被初始化为 undefined（存在暂时性死区 TDZ）。
3. 精准核对缩写与默认值：flex: 1 等价于 1 1 0% 而非仅 flex-grow: 1；addEventListener 第三个参数默认 false（冒泡阶段）；z-index 对定位元素及 flex/grid 子项生效。
4. 多选题必须逐项校验所有选项，确保不漏选、不错选。
5. 判断题通常 A=对、B=错，请同时给出选项字母与对错结论。";

pub const GENERAL_CALIBRATION: &str = "【通用全科作答准则】
1. 仔细识别题型（单选题、多选题、判断题、填空题、简答题）。
2. 多选题逐项验证每个选项的正误，宁准勿漏。
3. 判断题通常 A=对、B=错，请同时写明选项字母与“对/错”。
4. 遇到计算、逻辑或代码推演题，先严谨核对每一步再给最终结论。";

pub const TRUNCATION_GUARD: &str = "【完整性校验（防瞎猜）】
如果截图中某道题的选项明显被屏幕上下边缘截断不全（例如只能看到A、B看不到完整C、D），不要强行瞎猜该题：单题时直接回复「题目不完整或被遮挡，请滚动页面后重识」；多题同屏时仅对完整可见的题作答，被截断的那道题标注「选项不全」。";

/// 将旧版或模型偶发输出的孤立词「滚屏重识」统一规范化为可读状态提示（M11 BUG-016）
pub fn normalize_truncated_answer(answer: &str) -> String {
    let trimmed = answer.trim();
    if trimmed == "滚屏重识"
        || trimmed == "滚屏"
        || trimmed == "请滚屏重识"
        || trimmed.starts_with("滚屏重识")
    {
        return "题目不完整或被遮挡，请滚动页面后重识".to_string();
    }
    trimmed.to_string()
}

/// 判定模型返回是否属于「无有效考题 / 截断遮挡 / 无法识别」类无效结果（M11 BUG-022 / BUG-023）
pub fn is_invalid_or_non_question_answer(answer: &str, reason: &str) -> bool {
    let ans = answer.trim();
    if ans.is_empty() {
        return true;
    }
    let normalized = normalize_truncated_answer(ans);
    // 若明确是有效单选/多选/判断/多题字母结论（如 "A", "ACD", "1:A 2:BC", "正确"），不误判为无效
    let looks_like_valid_choice = {
        let up = normalized.to_ascii_uppercase();
        let clean: String = up
            .chars()
            .filter(|c| !c.is_whitespace() && *c != ',' && *c != '、')
            .collect();
        (!clean.is_empty()
            && clean.len() <= 6
            && clean.chars().all(|c| matches!(c, 'A'..='F')))
            || normalized == "正确"
            || normalized == "错误"
            || normalized == "对"
            || normalized == "错"
    };
    if looks_like_valid_choice {
        return false;
    }

    let invalid_markers = [
        "滚屏重识",
        "题目不完整或被遮挡",
        "题目不完整",
        "选项不全",
        "无题目可答",
        "没有题目",
        "未发现考题",
        "未包含考题",
        "未检测到考题",
        "未识别出有效答案",
        "无法作答",
        "无法识别",
        "非考题",
        "截图为手机桌面",
        "截图未包含",
        "不是题目",
        "无有效考题",
    ];
    if invalid_markers.iter().any(|m| normalized.contains(m)) {
        return true;
    }
    let rsn = reason.trim();
    (normalized == "无" || normalized == "无答案" || normalized.starts_with("无法确定"))
        && (rsn.is_empty() || invalid_markers.iter().any(|m| rsn.contains(m)))
}

/// 自动监测低信息量与非考题门禁（M11 BUG-016）：至少 8 个有效字符且具备基本题干/选项/问句特征
pub fn has_exam_question_signal(ocr_text: &str, extracted_with_options: usize) -> bool {
    let compact: String = ocr_text
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect();
    if compact.chars().count() < 8 {
        return false;
    }
    if extracted_with_options > 0 {
        return true;
    }
    let has_option_marker = ocr_text.lines().any(|line| {
        let t = line.trim_start();
        let bytes = t.as_bytes();
        bytes.len() >= 2
            && matches!(bytes[0], b'A'..=b'F' | b'a'..=b'f')
            && matches!(bytes[1], b'.' | b')' | b':' | b' ' | b'\t')
            || t.starts_with("A、")
            || t.starts_with("B、")
            || t.starts_with("C、")
            || t.starts_with("D、")
    });
    let question_keywords = [
        "？", "?", "（", "(", "以下", "下列", "关于", "属于", "正确", "错误", "单选", "多选",
        "判断", "填空", "简答", "下列说法", "表述", "不正确的", "正确的是", "题目",
    ];
    let has_keyword = question_keywords.iter().any(|kw| ocr_text.contains(kw));
    let has_numbered_stem = ocr_text.lines().any(|line| {
        let t = line.trim_start();
        let mut chars = t.chars();
        if let Some(first) = chars.next() {
            if first.is_ascii_digit() {
                let rest: String = chars.take(3).collect();
                return rest.contains('.') || rest.contains('、') || rest.contains('）') || rest.contains(')');
            }
        }
        false
    });
    has_option_marker || has_keyword || has_numbered_stem
}

/// 归一化题干前 40 个有效字符（去空白与标点、统一小写），用于 20 槽语义去重
pub fn normalize_stem_prefix_40(text: &str) -> String {
    text.chars()
        .filter(|c| c.is_alphanumeric() || ('\u{4e00}'..='\u{9fff}').contains(c))
        .flat_map(|c| c.to_lowercase())
        .take(40)
        .collect()
}

/// 基于字符 bigram Dice 系数计算两段归一化题干前缀的相似度（0.0..=1.0）
pub fn stem_prefix_similarity(a: &str, b: &str) -> f64 {
    if a.is_empty() || b.is_empty() {
        return 0.0;
    }
    if a == b {
        return 1.0;
    }
    let ca: Vec<char> = a.chars().collect();
    let cb: Vec<char> = b.chars().collect();
    if ca.len() < 2 || cb.len() < 2 {
        return if a == b { 1.0 } else { 0.0 };
    }
    let mut map_a: std::collections::HashMap<(char, char), usize> = std::collections::HashMap::new();
    for pair in ca.windows(2) {
        *map_a.entry((pair[0], pair[1])).or_insert(0) += 1;
    }
    let mut overlap = 0usize;
    for pair in cb.windows(2) {
        if let Some(cnt) = map_a.get_mut(&(pair[0], pair[1])) {
            if *cnt > 0 {
                *cnt -= 1;
                overlap += 1;
            }
        }
    }
    (2.0 * overlap as f64) / ((ca.len() - 1 + cb.len() - 1) as f64)
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ParsedAnswerSummary {
    pub answer: String,
    pub qtype: String,
    pub reason: String,
    pub question: String,
    pub raw: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BankHitRecord {
    pub page_number: i32,
    pub bank_id: String,
    pub bank_name: String,
    pub question_id: Option<i64>,
    pub reordered: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub mapped_options: Vec<MappedOptionDetail>,
    pub qtype: String,
    pub answer_display: String,
    pub multi_token: String,
    pub single_answer_only: String,
    pub qa_answer: String,
    pub explanation: String,
    pub prompt: String,
    pub options: Vec<String>,
}

fn countdown_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^\s*\d{1,2}\s*[:：]\s*\d{2}(?:\s*[:：]\s*\d{2})?\s*$").unwrap())
}

fn answer_sheet_num_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^(?:\d{1,3}\s+){3,}\d{1,3}$|^\d{1,3}$").unwrap())
}

fn question_start_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"^\s*(?:第\s*)?(\d{1,3})\s*(?:题|[.、．:：)）])\s*(.*)$").unwrap()
    })
}

fn qtype_tag_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"^\s*[\[【(（]\s*(单选题|单选|多选题|多选|不定项选择题|判断题|判断|是非题|填空题|简答题)\s*[\]】)）]\s*").unwrap()
    })
}

fn option_start_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^\s*([A-Fa-f])\s*[.、．:：)）\s]\s*(.+)$").unwrap())
}

fn inline_option_split_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?:^|\s{2,})([A-Fa-f])\s*[.、．:：)）]\s*").unwrap())
}

fn is_noise_line(line: &OcrLine) -> bool {
    let trimmed = line.text.trim();
    if trimmed.is_empty() {
        return true;
    }
    // 过滤边缘极小水印或页脚
    if line.height > 0.0 && line.height < 0.012 && (line.y < 0.03 || line.y > 0.96) {
        return true;
    }
    if countdown_re().is_match(trimmed) {
        return true;
    }
    if answer_sheet_num_re().is_match(trimmed) {
        return true;
    }
    false
}

/// 将 OCR 文本行按 Y 轴行聚类并解析为结构化单题/多题列表，供本地题库严格匹配
pub fn extract_questions_from_ocr(lines: &[OcrLine]) -> Vec<PageQuestion> {
    let mut filtered: Vec<&OcrLine> = lines.iter().filter(|l| !is_noise_line(l)).collect();
    if filtered.is_empty() {
        return Vec::new();
    }

    // 若全部携带坐标则按 Y -> X 排序，否则保留输入顺序
    let has_coords = filtered.iter().any(|l| l.y > 0.0 || l.x > 0.0);
    if has_coords {
        filtered.sort_by(|a, b| {
            if (a.y - b.y).abs() > 0.015 {
                a.y.total_cmp(&b.y)
            } else {
                a.x.total_cmp(&b.x)
            }
        });
    }

    // 同行合并（Y 差值 <= 0.012）
    let mut visual_rows: Vec<String> = Vec::new();
    let mut last_y: Option<f64> = None;
    for line in filtered {
        let text = line.text.trim();
        if text.is_empty() {
            continue;
        }
        if has_coords {
            if let Some(py) = last_y {
                if (line.y - py).abs() <= 0.012 {
                    if let Some(prev) = visual_rows.last_mut() {
                        prev.push_str("  ");
                        prev.push_str(text);
                        continue;
                    }
                }
            }
            last_y = Some(line.y);
        }
        visual_rows.push(text.to_string());
    }

    let mut questions: Vec<PageQuestion> = Vec::new();
    let mut current: Option<PageQuestion> = None;
    let mut next_seq: i32 = 1;

    let flush_current = |cur: &mut Option<PageQuestion>, out: &mut Vec<PageQuestion>| {
        if let Some(mut q) = cur.take() {
            q.stem = q.stem.trim().to_string();
            if !q.stem.is_empty() {
                // 仅看到 1 个选项且非判断题，视为截断不全，触发防瞎猜保护
                let qtype_norm = q
                    .qtype
                    .as_deref()
                    .map(normalize_question_type)
                    .unwrap_or_default();
                if q.options.len() == 1 && qtype_norm != "判断题" {
                    q.complete = Some(false);
                } else {
                    q.complete = Some(true);
                }
                out.push(q);
            }
        }
    };

    for row in visual_rows {
        let trimmed = row.trim();
        if trimmed.is_empty() {
            continue;
        }

        // 先检测是否为选项行（支持单行多选项，如 "A. 选项1   B. 选项2"）
        let inline_matches: Vec<_> = inline_option_split_re().captures_iter(trimmed).collect();
        if inline_matches.len() >= 2 && current.is_some() {
            if let Some(ref mut q) = current {
                for (i, cap) in inline_matches.iter().enumerate() {
                    let full_match = cap.get(0).unwrap();
                    let letter = cap.get(1).unwrap().as_str().to_ascii_uppercase();
                    let val_start = full_match.end();
                    let val_end = if i + 1 < inline_matches.len() {
                        inline_matches[i + 1].get(0).unwrap().start()
                    } else {
                        trimmed.len()
                    };
                    let opt_text = trimmed[val_start..val_end].trim().to_string();
                    if !opt_text.is_empty() {
                        q.options.push(PageOption {
                            letter,
                            text: opt_text,
                        });
                    }
                }
            }
            continue;
        }

        if let Some(cap) = option_start_re().captures(trimmed) {
            let letter = cap.get(1).unwrap().as_str().to_ascii_uppercase();
            let opt_text = cap.get(2).unwrap().as_str().trim().to_string();
            if let Some(ref mut q) = current {
                q.options.push(PageOption {
                    letter,
                    text: opt_text,
                });
                continue;
            }
        }

        // 检测新题开头（如 "1. ..." / "2、..." / "第3题 ..."）
        if let Some(cap) = question_start_re().captures(trimmed) {
            let num: i32 = cap
                .get(1)
                .and_then(|m| m.as_str().parse().ok())
                .unwrap_or(next_seq);
            let rest = cap.get(2).map(|m| m.as_str().trim()).unwrap_or("");
            // 若当前题已有选项，或者新题号严格递增/起始，则切分新题
            let should_split = match &current {
                None => true,
                Some(prev) => !prev.options.is_empty() || Some(num) != prev.page_number,
            };
            if should_split && !rest.is_empty() {
                flush_current(&mut current, &mut questions);
                let (qtype, clean_stem) = extract_leading_qtype(rest);
                current = Some(PageQuestion {
                    page_number: Some(num),
                    qtype,
                    stem: clean_stem,
                    options: Vec::new(),
                    complete: Some(true),
                });
                next_seq = num + 1;
                continue;
            }
        }

        // 追加到当前题干或最后一个选项（跨行续行）
        if let Some(ref mut q) = current {
            if let Some(last_opt) = q.options.last_mut() {
                last_opt.text.push(' ');
                last_opt.text.push_str(trimmed);
            } else {
                if !q.stem.is_empty() {
                    q.stem.push(' ');
                }
                q.stem.push_str(trimmed);
            }
        } else {
            let (qtype, clean_stem) = extract_leading_qtype(trimmed);
            current = Some(PageQuestion {
                page_number: Some(next_seq),
                qtype,
                stem: clean_stem,
                options: Vec::new(),
                complete: Some(true),
            });
            next_seq += 1;
        }
    }

    flush_current(&mut current, &mut questions);
    questions
}

fn extract_leading_qtype(text: &str) -> (Option<String>, String) {
    if let Some(cap) = qtype_tag_re().captures(text) {
        let raw_type = cap.get(1).map(|m| m.as_str()).unwrap_or("");
        let rest = text[cap.get(0).unwrap().end()..].trim().to_string();
        let norm = normalize_question_type(raw_type);
        let qtype = if norm.is_empty() {
            Some(raw_type.to_string())
        } else {
            Some(norm)
        };
        (qtype, rest)
    } else {
        (None, text.trim().to_string())
    }
}

/// 规范化多题编号答案（如 1:A  2:C  3:ABD）
pub fn normalize_numbered_answers(mut summary: ParsedAnswerSummary) -> ParsedAnswerSummary {
    static NUM_ANS_RE: OnceLock<Regex> = OnceLock::new();
    let re = NUM_ANS_RE.get_or_init(|| {
        Regex::new(
            r"(?i)(?:^|[\s,，;；、])(\d{1,3})\s*[:：.、．]\s*([A-F]{1,8}(?:[ \t]*(?:正确|错误|[对错]))?|(?:正确|错误|[对错])|滚屏(?:重识)?)(?:\s*[（(][^）)\r\n]{1,8}[）)])?",
        )
        .unwrap()
    });

    let mut ordered: BTreeMap<i32, String> = BTreeMap::new();
    for cap in re.captures_iter(&summary.answer) {
        if let (Some(num_m), Some(ans_m)) = (cap.get(1), cap.get(2)) {
            if let Ok(num) = num_m.as_str().parse::<i32>() {
                let clean_ans: String = ans_m
                    .as_str()
                    .to_ascii_uppercase()
                    .chars()
                    .filter(|c| !c.is_whitespace())
                    .collect();
                ordered.insert(num, clean_ans);
            }
        }
    }
    if ordered.len() < 2 {
        return summary;
    }
    summary.answer = ordered
        .iter()
        .map(|(n, a)| format!("{n}:{a}"))
        .collect::<Vec<_>>()
        .join("  ");
    if summary.qtype.is_empty() {
        summary.qtype = format!("同屏多题({}道)", ordered.len());
    }
    summary
}

/// 解析模型结构化输出（【答案】【题型】【解析】【题目】），1:1 对齐 shared-core/answer-parser.ts
pub fn parse_answer_summary(raw_text: &str) -> ParsedAnswerSummary {
    let clean = raw_text.replace("\r\n", "\n").trim().to_string();
    let mut out = ParsedAnswerSummary {
        raw: clean.clone(),
        ..Default::default()
    };
    if clean.is_empty() {
        return out;
    }

    static TAG_RE: OnceLock<Regex> = OnceLock::new();
    let tag_re = TAG_RE.get_or_init(|| Regex::new(r"【(答案|题型|解析|题目)】\s*").unwrap());

    let matches: Vec<_> = tag_re.captures_iter(&clean).collect();
    if !matches.is_empty() {
        for (i, cap) in matches.iter().enumerate() {
            let tag = cap.get(1).unwrap().as_str();
            let start = cap.get(0).unwrap().end();
            let end = if i + 1 < matches.len() {
                matches[i + 1].get(0).unwrap().start()
            } else {
                clean.len()
            };
            let val = clean[start..end].trim().to_string();
            match tag {
                "答案" => out.answer = val,
                "题型" => out.qtype = val,
                "解析" => out.reason = val,
                "题目" => out.question = val,
                _ => {}
            }
        }
        return normalize_numbered_answers(out);
    }

    let numbered = normalize_numbered_answers(ParsedAnswerSummary {
        answer: clean.clone(),
        raw: clean.clone(),
        ..Default::default()
    });
    if !numbered.qtype.is_empty() {
        return numbered;
    }

    let first_line = clean
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty())
        .unwrap_or("");
    static FIRST_RE: OnceLock<Regex> = OnceLock::new();
    let first_re = FIRST_RE.get_or_init(|| {
        Regex::new(r"^((?:[A-Fa-f]{1,4}(?:\s*(?:正确|错误|[对错]))?)|(?:正确|错误|[对错]))\s*[（(]([^）)]+)[）)]").unwrap()
    });
    if let Some(cap) = first_re.captures(first_line) {
        out.answer = cap.get(1).unwrap().as_str().trim().to_string();
        out.qtype = cap.get(2).unwrap().as_str().trim().to_string();
    } else {
        out.answer = first_line.to_string();
    }
    out
}

/// 同屏多题部分命中合并：命中题强采本地题库答案，未命中题由模型补齐
pub fn merge_partial_bank_and_model(
    bank_hits: &[BankHitRecord],
    model_summary: &ParsedAnswerSummary,
) -> ParsedAnswerSummary {
    static PAIR_RE: OnceLock<Regex> = OnceLock::new();
    let pair_re = PAIR_RE.get_or_init(|| {
        Regex::new(r"(?i)(\d{1,3})\s*[:：.、．]\s*([A-F]{1,8}(?:[对错])?|(?:正确|错误|[对错])|滚屏(?:重识)?)").unwrap()
    });

    let mut merged: BTreeMap<i32, String> = BTreeMap::new();
    for cap in pair_re.captures_iter(&model_summary.answer) {
        if let (Some(n), Some(a)) = (cap.get(1), cap.get(2)) {
            if let Ok(num) = n.as_str().parse::<i32>() {
                merged.insert(num, a.as_str().to_ascii_uppercase());
            }
        }
    }

    // 题库命中覆盖模型结果（强采本地题库）
    let mut bank_reasons = Vec::new();
    for hit in bank_hits {
        merged.insert(hit.page_number, hit.multi_token.clone());
        let note = if hit.reordered {
            format!(
                "{}: 命中本地题库「{}」（选项换序已重映射）{}",
                hit.page_number,
                hit.bank_name,
                if hit.explanation.is_empty() {
                    String::new()
                } else {
                    format!(" · {}", hit.explanation)
                }
            )
        } else {
            format!(
                "{}: 命中本地题库「{}」{}",
                hit.page_number,
                hit.bank_name,
                if hit.explanation.is_empty() {
                    String::new()
                } else {
                    format!(" · {}", hit.explanation)
                }
            )
        };
        bank_reasons.push(note);
    }

    let answer = if !merged.is_empty() {
        merged
            .iter()
            .map(|(n, a)| format!("{n}:{a}"))
            .collect::<Vec<_>>()
            .join("  ")
    } else {
        model_summary.answer.clone()
    };

    let qtype = if merged.len() > 1 {
        format!("同屏多题({}道)", merged.len())
    } else if !model_summary.qtype.is_empty() {
        model_summary.qtype.clone()
    } else {
        bank_hits
            .first()
            .map(|h| h.qtype.clone())
            .unwrap_or_else(|| "多题混合".to_string())
    };

    let mut reason_parts = bank_reasons;
    if !model_summary.reason.trim().is_empty() {
        reason_parts.push(format!("【模型补齐解析】\n{}", model_summary.reason.trim()));
    }

    ParsedAnswerSummary {
        answer,
        qtype,
        reason: reason_parts.join("\n"),
        question: model_summary.question.clone(),
        raw: model_summary.raw.clone(),
    }
}

pub fn build_solve_prompts(
    custom_syllabus: Option<&str>,
    is_multi_layout: bool,
    missed_numbers: &[i32],
) -> (String, String) {
    let calibration = custom_syllabus
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(FRONTEND_CALIBRATION);

    let system = format!(
        "你是高精度考试审题与解题助手。请严格按以下结构化格式作答，不要输出多余寒暄：\n\
【答案】单题写最终选项字母（如：C 或 ABC 或 A 对）；若同屏多题则写在一行（如：1:A  2:C  3:ABD）\n\
【题型】单选题 / 多选题 / 判断题 / 填空题 / 简答题 / 同屏多题(N道)\n\
【解析】单题1~2句直击考点；多题则按题号逐行说明理由\n\
【题目】还原识别出的题干与选项\n\n\
{calibration}\n\n\
{TRUNCATION_GUARD}"
    );

    let user = if !missed_numbers.is_empty() {
        let nums = missed_numbers
            .iter()
            .map(ToString::to_string)
            .collect::<Vec<_>>()
            .join("、");
        format!(
            "请识别图片中的题目，重点准确作答第 {nums} 题，并按【答案】【题型】【解析】【题目】格式输出全部题号的答案（如 1:A  2:B）。"
        )
    } else if is_multi_layout {
        "请识别截图中所有完整可见的考题，按题号依次作答并严格使用【答案】【题型】【解析】【题目】格式输出。".to_string()
    } else {
        "请仔细阅读截图中的考题与所有选项，按【答案】【题型】【解析】【题目】格式直接给出精准答案与简明考点解析。".to_string()
    };

    (system, user)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ocr_layout_extracts_single_and_multi_questions_with_inline_options() {
        let lines = vec![
            OcrLine { text: "00:42:18".into(), confidence: 0.99, x: 0.85, y: 0.01, width: 0.1, height: 0.02 },
            OcrLine { text: "1. [单选题] 以下关于 flex: 1 说法正确的是（）".into(), confidence: 0.98, x: 0.05, y: 0.10, width: 0.8, height: 0.03 },
            OcrLine { text: "A. 等价于 flex: 1 1 0%   B. 等价于 flex-grow: 1".into(), confidence: 0.98, x: 0.05, y: 0.16, width: 0.8, height: 0.03 },
            OcrLine { text: "C. 等价于 flex: 1 0 auto".into(), confidence: 0.98, x: 0.05, y: 0.22, width: 0.4, height: 0.03 },
            OcrLine { text: "D. 无法用于弹性子项".into(), confidence: 0.98, x: 0.05, y: 0.28, width: 0.4, height: 0.03 },
            OcrLine { text: "2. [判断题] let 声明存在暂时性死区".into(), confidence: 0.98, x: 0.05, y: 0.40, width: 0.6, height: 0.03 },
            OcrLine { text: "A. 正确".into(), confidence: 0.98, x: 0.05, y: 0.46, width: 0.2, height: 0.03 },
            OcrLine { text: "B. 错误".into(), confidence: 0.98, x: 0.05, y: 0.52, width: 0.2, height: 0.03 },
        ];

        let parsed = extract_questions_from_ocr(&lines);
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].page_number, Some(1));
        assert_eq!(parsed[0].qtype.as_deref(), Some("单选题"));
        assert_eq!(parsed[0].options.len(), 4);
        assert_eq!(parsed[0].options[1].letter, "B");
        assert_eq!(parsed[1].page_number, Some(2));
        assert_eq!(parsed[1].qtype.as_deref(), Some("判断题"));
        assert_eq!(parsed[1].options.len(), 2);
    }

    #[test]
    fn answer_parser_and_partial_hybrid_merge_prioritize_bank_hits() {
        let model_raw = "【答案】1:B  2:C  3:ABD\n【题型】同屏多题(3道)\n【解析】2: C正确\n3: ABD均正确\n【题目】3道前端题";
        let model_summary = parse_answer_summary(model_raw);
        assert_eq!(model_summary.answer, "1:B  2:C  3:ABD");

        let bank_hits = vec![BankHitRecord {
            page_number: 1,
            bank_id: "b1".into(),
            bank_name: "前端核心题库".into(),
            question_id: Some(10),
            reordered: true,
            mapped_options: vec![],
            qtype: "单选题".into(),
            answer_display: "A".into(),
            multi_token: "A".into(),
            single_answer_only: "A（单选）".into(),
            qa_answer: "A".into(),
            explanation: "flex:1 = 1 1 0%".into(),
            prompt: "flex:1".into(),
            options: vec!["1 1 0%".into()],
        }];

        let merged = merge_partial_bank_and_model(&bank_hits, &model_summary);
        // 第1题强采题库 A，2、3题采模型 C / ABD
        assert_eq!(merged.answer, "1:A  2:C  3:ABD");
        assert!(merged.reason.contains("命中本地题库「前端核心题库」"));
        assert!(merged.reason.contains("选项换序已重映射"));
    }
}
