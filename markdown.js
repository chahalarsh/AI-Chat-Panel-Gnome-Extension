// Tiny Markdown -> Pango markup converter for chat replies.
// Handles: fenced code blocks, inline code, **bold**, *italic*, headings,
// bullet and numbered lists. Anything else is shown as plain text.
// The caller validates the result with Pango.parse_markup() and falls back to
// plain text if some odd nesting produced invalid markup.

const CODE_LINE_OPEN = '<span font_family="monospace" background="#00000055">';

function esc(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// `text` must already be escaped.
function inline(text) {
    // Pull inline code out first so its contents are not touched by bold/italic rules.
    const codes = [];
    text = text.replace(/`([^`\n]+)`/g, (_m, code) => {
        codes.push(code);
        return `\u0000${codes.length - 1}\u0000`;
    });

    text = text
        .replace(/\*\*([^*\n]+?)\*\*/g, '<b>$1</b>')
        .replace(/(^|[^*\w])\*([^*\s][^*\n]*?)\*(?![*\w])/g, '$1<i>$2</i>');

    return text.replace(/\u0000(\d+)\u0000/g,
        (_m, i) => `<span font_family="monospace" background="#00000055"> ${codes[Number(i)]} </span>`);
}

export function markdownToPango(src) {
    const out = [];
    let inCode = false;

    for (const raw of src.split('\n')) {
        if (/^\s*```/.test(raw)) {
            inCode = !inCode; // hide the fence lines themselves
            continue;
        }
        if (inCode) {
            // An unclosed fence (mid-stream) simply keeps rendering as code.
            out.push(`${CODE_LINE_OPEN}${esc(raw) || ' '}</span>`);
            continue;
        }

        const line = esc(raw);
        let m;
        if ((m = /^#{1,6}\s+(.*)$/.exec(line)))
            out.push(`<span size="large" weight="bold">${inline(m[1])}</span>`);
        else if ((m = /^(\s*)[-*+]\s+(.*)$/.exec(line)))
            out.push(`${m[1]}\u2022  ${inline(m[2])}`);
        else if ((m = /^(\s*)(\d+)[.)]\s+(.*)$/.exec(line)))
            out.push(`${m[1]}${m[2]}.  ${inline(m[3])}`);
        else
            out.push(inline(line));
    }
    return out.join('\n');
}
