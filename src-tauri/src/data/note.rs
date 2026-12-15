//! The Tasks note's sanitiser (BUILD_V1.md 4.10). The core is the authority; the page has a matching copy, and both
//! run the shared corpus in `tests/note-corpus.json`.
//!
//! The HTML is rebuilt from tokens: nothing of the input is passed through. A hand-written tokenizer feeds a small
//! tree builder that keeps only `p, b, strong, i, em, u, s, strike, ul, ol, li, br` (lowercase, no attributes), turns
//! `div` into `p`, unwraps every other tag, drops a list of elements together with their content, and repairs the
//! structure. Text is decoded (a few named entities and valid numeric references) and escaped again (`& < >` only).
//! The output is idempotent: sanitising it again changes nothing.
//!
//! The cursor works on bytes but only ever slices at ASCII delimiters (`<`, `>`, `&`, `;`, quotes, whitespace), which
//! are always character boundaries in UTF-8, so no input can make it panic. It is linear in the input length.

/// The longest cleaned note that is stored, in bytes of UTF-8.
pub const MAX_BYTES: usize = 200_000;
/// Input longer than this is refused before it is tokenized at all.
pub const MAX_INPUT_BYTES: usize = 4 * MAX_BYTES;
/// Elements nested deeper than this are not opened (their text is kept).
pub const MAX_DEPTH: usize = 20;

/// The message for a note that is too long (ready to show).
pub const TOO_LONG: &str =
    "The note is too long to save. Make it shorter and it will be saved again.";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum El {
    P,
    B,
    Strong,
    I,
    Em,
    U,
    S,
    Strike,
    Ul,
    Ol,
    Li,
}

impl El {
    fn name(self) -> &'static str {
        match self {
            Self::P => "p",
            Self::B => "b",
            Self::Strong => "strong",
            Self::I => "i",
            Self::Em => "em",
            Self::U => "u",
            Self::S => "s",
            Self::Strike => "strike",
            Self::Ul => "ul",
            Self::Ol => "ol",
            Self::Li => "li",
        }
    }

    fn is_list(self) -> bool {
        matches!(self, Self::Ul | Self::Ol)
    }
}

/// What a tag name stands for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Kind {
    Keep(El),
    Br,
    /// The tag goes, its content stays.
    Unwrap,
    /// The tag and everything up to its matching close tag (or the end) go.
    DropWithContent,
}

/// `name` is already lowercase (ASCII).
fn classify(name: &[u8]) -> Kind {
    match name {
        b"p" | b"div" => Kind::Keep(El::P),
        b"b" => Kind::Keep(El::B),
        b"strong" => Kind::Keep(El::Strong),
        b"i" => Kind::Keep(El::I),
        b"em" => Kind::Keep(El::Em),
        b"u" => Kind::Keep(El::U),
        b"s" => Kind::Keep(El::S),
        b"strike" => Kind::Keep(El::Strike),
        b"ul" => Kind::Keep(El::Ul),
        b"ol" => Kind::Keep(El::Ol),
        b"li" => Kind::Keep(El::Li),
        b"br" => Kind::Br,
        b"script" | b"style" | b"iframe" | b"object" | b"embed" | b"applet" | b"svg" | b"math"
        | b"template" | b"noscript" | b"textarea" | b"title" | b"select" | b"option" | b"head"
        | b"frameset" | b"noframes" | b"noembed" | b"xmp" | b"plaintext" => Kind::DropWithContent,
        _ => Kind::Unwrap,
    }
}

/// Cleans the note's HTML (see the module comment). Content with no visible text gives `""`.
pub fn sanitize(input: &str) -> String {
    let text = strip_controls(input);
    let s = text.as_str();
    let b = s.as_bytes();
    let mut out = Builder::default();
    let mut i = 0;
    let mut text_start = 0;
    while i < b.len() {
        if b[i] != b'<' {
            i += 1;
            continue;
        }
        let next = b.get(i + 1).copied();
        let after = match next {
            Some(c) if c.is_ascii_alphabetic() => {
                out.text(&s[text_start..i]);
                start_tag(b, i + 1, &mut out)
            }
            Some(b'/') if b.get(i + 2).is_some_and(u8::is_ascii_alphabetic) => {
                out.text(&s[text_start..i]);
                read_tag(b, i + 2).map(|tag| {
                    if let Kind::Keep(el) = classify(&tag.name) {
                        out.end(el);
                    }
                    tag.end
                })
            }
            Some(b'!') | Some(b'?') => {
                out.text(&s[text_start..i]);
                if b[i + 1..].starts_with(b"!--") {
                    find(b, i + 4, b"-->").map(|p| p + 3)
                } else {
                    find(b, i + 2, b">").map(|p| p + 1)
                }
            }
            // Any other `<` is text.
            _ => {
                i += 1;
                continue;
            }
        };
        // `None`: the construct runs to the end of the input and is dropped.
        i = after.unwrap_or(b.len());
        text_start = i;
    }
    out.text(&s[text_start..]);
    out.finish()
}

/// Removes NUL and every other control character except tab and newline; `\r\n` becomes `\n` (a lone `\r` is a
/// control character and goes).
fn strip_controls(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\r' if chars.peek() == Some(&'\n') => {}
            '\t' | '\n' => out.push(c),
            c if c.is_control() => {}
            c => out.push(c),
        }
    }
    out
}

fn is_space(c: u8) -> bool {
    matches!(c, b' ' | b'\t' | b'\n' | b'\x0c' | b'\r')
}

/// The first index `>= from` where `needle` starts.
fn find(b: &[u8], from: usize, needle: &[u8]) -> Option<usize> {
    b.get(from..)?
        .windows(needle.len())
        .position(|w| w == needle)
        .map(|p| p + from)
}

struct Tag {
    /// Lowercase.
    name: Vec<u8>,
    /// The index just after the closing `>`.
    end: usize,
}

/// Reads a tag whose name starts at `i`: the name runs to whitespace, `/` or `>`. After the name, a quote character
/// anywhere starts a quoted run that may hold a `>` (the same rule as the page's copy); the first `>` outside such a
/// run ends the tag. `None` when the input ends before the tag does (also inside an unterminated quote).
fn read_tag(b: &[u8], mut i: usize) -> Option<Tag> {
    let start = i;
    while i < b.len() && !is_space(b[i]) && b[i] != b'/' && b[i] != b'>' {
        i += 1;
    }
    let name = b[start..i].to_ascii_lowercase();
    loop {
        match *b.get(i)? {
            b'>' => return Some(Tag { name, end: i + 1 }),
            q @ (b'"' | b'\'') => i = find(b, i + 1, &[q])? + 1,
            _ => i += 1,
        }
    }
}

/// A start tag whose name begins at `i`. Returns where the input continues (`None`: at the end).
fn start_tag(b: &[u8], i: usize, out: &mut Builder) -> Option<usize> {
    let tag = read_tag(b, i)?;
    match classify(&tag.name) {
        Kind::Keep(el) => out.start(el),
        Kind::Br => out.br(),
        Kind::Unwrap => {}
        Kind::DropWithContent => {
            let close = find_close(b, tag.end, &tag.name)?;
            return read_tag(b, close + 2).map(|t| t.end);
        }
    }
    Some(tag.end)
}

/// The index of the first `</name` (any case) at or after `from` that is followed by whitespace, `/`, `>` or the end.
fn find_close(b: &[u8], from: usize, name: &[u8]) -> Option<usize> {
    let mut i = from;
    loop {
        let p = find(b, i, b"</")?;
        let name_end = p + 2 + name.len();
        if b.get(p + 2..name_end)
            .is_some_and(|n| n.eq_ignore_ascii_case(name))
            && b.get(name_end)
                .is_none_or(|&c| is_space(c) || c == b'/' || c == b'>')
        {
            return Some(p);
        }
        i = p + 1;
    }
}

/// Decodes `&...;` at the start of `s` (which begins with `&`). Returns the character and the length consumed.
fn entity(s: &str) -> Option<(char, usize)> {
    let b = s.as_bytes();
    if b.get(1) == Some(&b'#') {
        let (hex, digits_from) = match b.get(2) {
            Some(b'x' | b'X') => (true, 3),
            _ => (false, 2),
        };
        let mut i = digits_from;
        let mut value: u32 = 0;
        while let Some(&c) = b.get(i) {
            let digit = if hex {
                (c as char).to_digit(16)
            } else {
                (c as char).to_digit(10)
            };
            let Some(d) = digit else { break };
            // Saturates above the Unicode range (still invalid, still the same digits consumed).
            value = value
                .saturating_mul(if hex { 16 } else { 10 })
                .saturating_add(d)
                .min(0x11_0000);
            i += 1;
        }
        if i == digits_from || b.get(i) != Some(&b';') {
            return None;
        }
        let c = char::from_u32(value)
            .filter(|&c| c != '\0' && (!c.is_control() || c == '\t' || c == '\n'))?;
        return Some((c, i + 1));
    }
    let mut i = 1;
    while b.get(i).is_some_and(u8::is_ascii_alphanumeric) {
        i += 1;
    }
    if b.get(i) != Some(&b';') {
        return None;
    }
    let c = match &s[1..i] {
        "amp" => '&',
        "lt" => '<',
        "gt" => '>',
        "quot" => '"',
        "apos" => '\'',
        "nbsp" => '\u{a0}',
        _ => return None,
    };
    Some((c, i + 1))
}

/// Text with its entities decoded.
fn decode(raw: &str) -> std::borrow::Cow<'_, str> {
    if !raw.contains('&') {
        return raw.into();
    }
    let mut out = String::with_capacity(raw.len());
    let mut rest = raw;
    while let Some(p) = rest.find('&') {
        out.push_str(&rest[..p]);
        rest = &rest[p..];
        match entity(rest) {
            Some((c, len)) => {
                out.push(c);
                rest = &rest[len..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out.into()
}

/// Builds the output from tokens, keeping the structure valid.
#[derive(Default)]
struct Builder {
    out: String,
    stack: Vec<El>,
    /// Whether any text that is not whitespace was written.
    visible: bool,
}

impl Builder {
    fn top(&self) -> Option<El> {
        self.stack.last().copied()
    }

    fn in_list(&self) -> bool {
        self.top().is_some_and(El::is_list)
    }

    fn room(&self, n: usize) -> bool {
        self.stack.len() + n <= MAX_DEPTH
    }

    fn push(&mut self, el: El) {
        self.out.push('<');
        self.out.push_str(el.name());
        self.out.push('>');
        self.stack.push(el);
    }

    /// Closes the elements from the top down to `index` (included).
    fn close_to(&mut self, index: usize) {
        while self.stack.len() > index {
            if let Some(el) = self.stack.pop() {
                self.out.push_str("</");
                self.out.push_str(el.name());
                self.out.push('>');
            }
        }
    }

    /// Content directly inside `ul` or `ol` (text, `br`, any element but `li` or a nested list, which `start` handles)
    /// first gets an implicit `li`. `false` when the depth cap leaves no room for it: then the content is dropped.
    fn ensure_item(&mut self) -> bool {
        if !self.in_list() {
            return true;
        }
        if !self.room(1) {
            return false;
        }
        self.push(El::Li);
        true
    }

    fn text(&mut self, raw: &str) {
        if raw.is_empty() {
            return;
        }
        let text = decode(raw);
        let blank = text.chars().all(char::is_whitespace);
        if self.in_list() {
            // Whitespace between list items is not content.
            if blank {
                return;
            }
        }
        if !self.ensure_item() {
            return;
        }
        if !blank {
            self.visible = true;
        }
        for c in text.chars() {
            match c {
                '&' => self.out.push_str("&amp;"),
                '<' => self.out.push_str("&lt;"),
                '>' => self.out.push_str("&gt;"),
                c => self.out.push(c),
            }
        }
    }

    fn start(&mut self, el: El) {
        // `p` cannot hold `p`, `ul`, `ol` or `li`. A `p` is never above a list, so the nearest one is the one to close.
        if matches!(el, El::P | El::Ul | El::Ol | El::Li)
            && let Some(p) = self.stack.iter().rposition(|&e| e == El::P)
        {
            self.close_to(p);
        }
        if el == El::Li {
            // A new item ends the open item of the same list.
            if let Some(at) = self.stack.iter().rposition(|&e| e == El::Li || e.is_list())
                && self.stack[at] == El::Li
            {
                self.close_to(at);
            }
            // An `li` outside a list gets an implicit `ul`: the two are opened together or not at all. When they do
            // not fit, the tag is ignored and its text stays in the current element.
            if !self.in_list() {
                if !self.room(2) {
                    return;
                }
                self.push(El::Ul);
            }
        } else if el.is_list() && self.in_list() {
            // A list directly inside a list gets an implicit `li`: again both or neither.
            if !self.room(2) {
                return;
            }
            self.push(El::Li);
        } else if !self.ensure_item() {
            return;
        }
        if self.room(1) {
            self.push(el);
        }
    }

    fn br(&mut self) {
        if self.ensure_item() {
            self.out.push_str("<br>");
        }
    }

    /// A close tag closes down to its nearest open match; a stray one is ignored.
    fn end(&mut self, el: El) {
        if let Some(at) = self.stack.iter().rposition(|&e| e == el) {
            self.close_to(at);
        }
    }

    fn finish(mut self) -> String {
        self.close_to(0);
        if self.visible {
            self.out
        } else {
            String::new()
        }
    }
}

#[cfg(test)]
mod tests;
