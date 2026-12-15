use super::*;

const CORPUS: &str = include_str!("../../../tests/note-corpus.json");

const ALLOWED: &[&str] = &[
    "p", "b", "strong", "i", "em", "u", "s", "strike", "ul", "ol", "li", "br",
];

/// Checks the shape of an output: only allowed tags, lowercase, no attributes, properly nested, no deeper than the
/// cap, text escaped, no control characters except tab and newline.
fn assert_clean(out: &str, input: &str) {
    let mut stack: Vec<&str> = Vec::new();
    let mut rest = out;
    while let Some(p) = rest.find(['<', '>', '&']) {
        let text = &rest[..p];
        assert!(
            !text
                .chars()
                .any(|c| c.is_control() && c != '\t' && c != '\n'),
            "control character in {out:?} (from {input:?})"
        );
        rest = &rest[p..];
        if rest.starts_with('&') {
            assert!(
                ["&amp;", "&lt;", "&gt;"]
                    .iter()
                    .any(|e| rest.starts_with(e)),
                "bare & in {out:?} (from {input:?})"
            );
            rest = &rest[1..];
            continue;
        }
        assert!(rest.starts_with('<'), "bare > in {out:?} (from {input:?})");
        let end = rest.find('>').expect("tag closed");
        let tag = &rest[1..end];
        rest = &rest[end + 1..];
        if let Some(name) = tag.strip_prefix('/') {
            assert!(ALLOWED.contains(&name), "tag {tag:?} in {out:?}");
            assert_eq!(
                stack.pop(),
                Some(name),
                "misnested {out:?} (from {input:?})"
            );
        } else {
            assert!(
                ALLOWED.contains(&tag),
                "tag {tag:?} in {out:?} (from {input:?})"
            );
            if tag != "br" {
                stack.push(tag);
                assert!(stack.len() <= MAX_DEPTH, "too deep: {out:?}");
            }
        }
    }
    assert!(stack.is_empty(), "unclosed in {out:?} (from {input:?})");
    assert!(
        !rest
            .chars()
            .any(|c| c.is_control() && c != '\t' && c != '\n'),
        "control character in {out:?}"
    );
}

#[test]
fn every_corpus_case_passes_and_is_idempotent() {
    let corpus: serde_json::Value = serde_json::from_str(CORPUS).unwrap();
    let cases = corpus["cases"].as_array().unwrap();
    assert!(cases.len() >= 108, "the corpus has {} cases", cases.len());
    let mut failures = Vec::new();
    for case in cases {
        let name = case["name"].as_str().unwrap();
        let input = case["in"].as_str().unwrap();
        let expected = case["out"].as_str().unwrap();
        let got = sanitize(input);
        if got != expected {
            failures.push(format!(
                "{name}: {input:?} gave {got:?}, expected {expected:?}"
            ));
        }
        let again = sanitize(&got);
        if again != got {
            failures.push(format!("{name}: not idempotent: {got:?} then {again:?}"));
        }
        assert_clean(&got, input);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn outputs_are_idempotent_on_repairs() {
    for input in [
        "<ul><li>a<li>b</ul>c",
        "<ul>text<b>bold</b><br>x</ul>",
        "<li>outside</li>",
        "<p>a<ul><li>b</li></ul>c</p>",
        "<b><p>a<p>b</b>c",
        "<ol>\n  <li>a</li>\n  <li>b</li>\n</ol>",
        "<ul><ul><li>x</li></ul></ul>",
        "<div><div>a</div></div>",
        "&am<span>p;",
        "<<span>b>",
        "a</li>b</ul>c",
        "<p>&nbsp;x&#x26;&#60;b&#62;</p>",
    ] {
        let once = sanitize(input);
        assert_eq!(sanitize(&once), once, "{input:?}");
        assert_clean(&once, input);
    }
}

#[test]
fn list_repairs() {
    assert_eq!(
        sanitize("<ul><li>a<li>b</ul>"),
        "<ul><li>a</li><li>b</li></ul>"
    );
    assert_eq!(sanitize("<li>x</li>"), "<ul><li>x</li></ul>");
    assert_eq!(sanitize("<ul>x</ul>"), "<ul><li>x</li></ul>");
    assert_eq!(
        sanitize("<ul>\n<li>a</li>\n</ul>"),
        "<ul><li>a</li></ul>",
        "whitespace between items is dropped"
    );
    assert_eq!(sanitize("<p>a<li>b"), "<p>a</p><ul><li>b</li></ul>");
}

#[test]
fn nesting_deeper_than_the_cap_is_not_opened() {
    let deep_b = format!("{}x{}", "<b>".repeat(50), "</b>".repeat(50));
    let out = sanitize(&deep_b);
    assert_eq!(
        out,
        format!("{}x{}", "<b>".repeat(MAX_DEPTH), "</b>".repeat(MAX_DEPTH))
    );
    assert_eq!(sanitize(&out), out);

    let deep_list = format!("{}x{}", "<ul><li>".repeat(50), "</li></ul>".repeat(50));
    let out = sanitize(&deep_list);
    assert_clean(&out, &deep_list);
    // Ten levels open; the deeper `ul`s are not opened, so each deeper `li` becomes the next item of the deepest list.
    assert_eq!(
        out,
        format!(
            "{}{}x{}",
            "<ul><li>".repeat(MAX_DEPTH / 2),
            "</li><li>".repeat(50 - MAX_DEPTH / 2),
            "</li></ul>".repeat(MAX_DEPTH / 2)
        )
    );
    assert_eq!(sanitize(&out), out);

    // Unclosed, mixed and implicit nesting stays inside the cap too.
    let mixed = "<li><p><b>".repeat(40) + "y";
    let out = sanitize(&mixed);
    assert_clean(&out, &mixed);
    assert_eq!(sanitize(&out), out);
}

#[test]
fn multibyte_characters_next_to_markup_never_panic() {
    for input in [
        "<한",
        "</한",
        "<b한>x",
        "&한",
        "&#한",
        "&#x한;",
        "&#x1F600;",
        "&nbsp한",
        "<p title=\"한",
        "<p title='😀>",
        "a<!-한",
        "<!한",
        "<?한",
        "<script>한</scr",
        "<script>한</script한>",
        "é<",
        "é&",
        "<é>",
        "<<<😀",
        "&#128512;",
        "<b😀>x</b😀>",
        "한</",
        "😀<p",
        "<svg>😀</svg 😀>z",
    ] {
        let out = sanitize(input);
        assert_clean(&out, input);
        assert_eq!(sanitize(&out), out, "{input:?}");
    }
    assert_eq!(sanitize("&#x1F600;"), "😀");
    assert_eq!(sanitize("<한"), "&lt;한");
    assert_eq!(sanitize("<b한>x"), "x");
}

#[test]
fn every_prefix_of_a_mixed_note_is_handled() {
    let note = "<p class=\"a>b\">한글 &amp; <b>😀</b>&#x42;&nbsp;</p><!-- c --><ul><li>é<script>x</script></li></ul>";
    for (i, _) in note.char_indices() {
        let prefix = &note[..i];
        let out = sanitize(prefix);
        assert_clean(&out, prefix);
        assert_eq!(sanitize(&out), out, "{prefix:?}");
    }
}

#[test]
fn entities() {
    assert_eq!(
        sanitize("&#9;&#10;"),
        "",
        "tab and newline only: no visible text"
    );
    assert_eq!(sanitize("a&#9;b&#10;c"), "a\tb\nc");
    assert_eq!(sanitize("&#13;x"), "&amp;#13;x");
    assert_eq!(sanitize("&#x7F;x"), "&amp;#x7F;x");
    assert_eq!(sanitize("&#00065;"), "A");
    assert_eq!(
        sanitize("&#99999999999999999999;"),
        "&amp;#99999999999999999999;"
    );
    assert_eq!(sanitize("&AMP;"), "&amp;AMP;");
    assert_eq!(sanitize("&#;&#x;"), "&amp;#;&amp;#x;");
    assert_eq!(sanitize("&#60;script&#62;"), "&lt;script&gt;");
}

#[test]
fn a_lone_carriage_return_is_removed() {
    assert_eq!(sanitize("a\rb\r\n"), "ab\n");
}

/// A fixed-seed linear congruential generator, so the soup is the same on every run.
struct Lcg(u64);

impl Lcg {
    fn next(&mut self) -> u64 {
        self.0 = self
            .0
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        self.0 >> 33
    }
}

#[test]
fn byte_soup_never_panics_and_stays_clean() {
    const FRAGMENTS: &[&str] = &[
        "<",
        "</",
        ">",
        "/",
        "&",
        "&#",
        "&#x",
        ";",
        "amp",
        "lt;",
        "nbsp;",
        "#60;",
        "x",
        "41",
        "<script>",
        "</script>",
        "<b>",
        "</b>",
        "<i>",
        "<p>",
        "</p>",
        "<ul>",
        "</ul>",
        "<li>",
        "</li>",
        "<ol>",
        "<div>",
        "</div>",
        "<br>",
        "<br/>",
        "<span style=\"a>b\">",
        "<a href='javascript:x'>",
        "<!--",
        "-->",
        "<!",
        "<?",
        "<svg>",
        "</svg>",
        "<textarea>",
        "\"",
        "'",
        "=",
        " ",
        "\n",
        "\t",
        "\r",
        "\r\n",
        "\0",
        "\u{1}",
        "\u{7f}",
        "\u{85}",
        "한",
        "😀",
        "é",
        "\u{a0}",
        "<P ",
        "<SCRIPT",
        "</Script ",
        "<img src=x onerror=y>",
        "<![CDATA[",
        "]]>",
        "<title>",
        "plain",
        "<strike>",
        "<em>",
        "<u>",
        "<s>",
        "<strong>",
    ];
    let mut rng = Lcg(0x005e_ed0f_7a5c);
    for _ in 0..6000 {
        let len = (rng.next() % 40) as usize;
        let mut input = String::new();
        for _ in 0..len {
            input.push_str(FRAGMENTS[(rng.next() as usize) % FRAGMENTS.len()]);
        }
        let out = sanitize(&input);
        // Also: only allowed tag names, exactly, so no attribute survives.
        assert_clean(&out, &input);
        assert_eq!(sanitize(&out), out, "not idempotent for {input:?}");
    }
}

#[test]
fn size_limits() {
    assert_eq!(MAX_BYTES, 200_000);
    assert_eq!(MAX_INPUT_BYTES, 4 * MAX_BYTES);
    // A long note is linear work and stays intact.
    let long = "<p>".to_owned() + &"a".repeat(MAX_BYTES) + "</p>";
    let out = sanitize(&long);
    assert_eq!(out.len(), MAX_BYTES + 7);
}

// ---- the choices shared with the page's copy live in the corpus; these check what plain strings cannot ----

fn same(input: &str, expected: &str) {
    let out = sanitize(input);
    assert_eq!(out, expected, "{input:?}");
    assert_eq!(sanitize(&out), out, "not idempotent: {input:?}");
    assert_clean(&out, input);
}

#[test]
fn the_corpus_depth_cases_are_written_for_this_cap() {
    // The corpus spells out 19 and 18 open `b`s, so it assumes this cap.
    assert_eq!(MAX_DEPTH, 20);
    let corpus: serde_json::Value = serde_json::from_str(CORPUS).unwrap();
    let depth: Vec<&str> = corpus["cases"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["in"].as_str().unwrap())
        .filter(|input| input.starts_with(&"<b>".repeat(MAX_DEPTH - 2)))
        .collect();
    assert!(depth.len() >= 7, "{depth:?}");
}

#[test]
fn an_implicit_list_and_item_open_together_or_not_at_all() {
    let open = |n: usize| "<b>".repeat(n);
    let close = |n: usize| "</b>".repeat(n);
    let full = MAX_DEPTH - 1;
    // One place left: neither the implicit `ul` nor the `li` opens; the text stays in the current element.
    same(
        &format!("{}<li>x", open(full)),
        &format!("{}x{}", open(full), close(full)),
    );
    same(
        &format!("{}<li>x</li><li>y", open(full)),
        &format!("{}xy{}", open(full), close(full)),
    );
    // Two places left: both open.
    same(
        &format!("{}<li>x", open(full - 1)),
        &format!("{}<ul><li>x</li></ul>{}", open(full - 1), close(full - 1)),
    );
    // A list directly in a list needs an implicit `li` and the list itself: with one place left, neither opens and
    // the text gets the one implicit `li` that fits.
    same(
        &format!("{}<ul><ul>x</ul>y", open(full - 1)),
        &format!("{}<ul><li>x</li></ul>y{}", open(full - 1), close(full - 1)),
    );
    // With two places left, both open.
    same(
        &format!("{}<ul><ul><li>x", open(full - 3)),
        &format!(
            "{}<ul><li><ul><li>x</li></ul></li></ul>{}",
            open(full - 3),
            close(full - 3)
        ),
    );
    // Text directly in a list needs only the `li`: kept with one place left, dropped with none.
    same(
        &format!("{}<ul>x</ul>y", open(full - 1)),
        &format!("{}<ul><li>x</li></ul>y{}", open(full - 1), close(full - 1)),
    );
    same(
        &format!("{}<ul>x</ul>y", open(full)),
        &format!("{}<ul></ul>y{}", open(full), close(full)),
    );
}

#[test]
fn the_corpus_has_unique_names_plain_cases_and_no_invisible_raw_characters() {
    let corpus: serde_json::Value = serde_json::from_str(CORPUS).unwrap();
    let mut names = std::collections::BTreeSet::new();
    for case in corpus["cases"].as_array().unwrap() {
        let object = case.as_object().unwrap();
        let mut keys: Vec<&str> = object.keys().map(String::as_str).collect();
        keys.sort_unstable();
        assert_eq!(keys, ["in", "name", "out"], "{case}");
        assert!(object.values().all(serde_json::Value::is_string), "{case}");
        assert!(names.insert(case["name"].as_str().unwrap()), "{case}");
    }
    // Invisible characters are written as `\u` escapes, so a reader of the file sees them.
    let invisible = CORPUS.chars().find(|&c| {
        (c.is_control() && c != '\n' && c != '\r')
            || matches!(
                c,
                '\u{a0}' | '\u{feff}' | '\u{200b}'..='\u{200f}' | '\u{2028}' | '\u{2029}'
            )
    });
    assert_eq!(invisible, None);
}

#[test]
fn the_largest_accepted_input_of_list_tags_stays_clean() {
    for unit in ["<li>", "<ul>", "<b><li>"] {
        let input = unit.repeat(MAX_INPUT_BYTES / unit.len()) + "x";
        let out = sanitize(&input);
        assert_clean(&out, unit);
        assert!(out.ends_with("</ul>") || out.ends_with("</b>"), "{unit}");
        assert_eq!(sanitize(&out), out, "{unit}");
    }
}
