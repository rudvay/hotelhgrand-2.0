"""Minimal pure-Python PDF 1.4 tabular report generator (no native binary dependencies)."""


def _escape_pdf_text(value: str) -> str:
    ascii_safe = "".join(ch if 32 <= ord(ch) <= 126 else "?" for ch in str(value))
    return ascii_safe.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def build_tabular_pdf(
    *,
    title: str,
    subtitle_lines: list[str],
    sections: list[tuple[str, list[str], list[list[str]]]],
) -> bytes:
    """Render a structured multi-page PDF 1.4 document with Helvetica typography."""
    lines_per_page = 48
    pages_commands: list[list[str]] = []

    rendered_lines: list[tuple[str, bool, int]] = []
    rendered_lines.append((title, True, 14))
    for sub in subtitle_lines:
        rendered_lines.append((sub, False, 9))
    rendered_lines.append(("", False, 9))

    for heading, headers, rows in sections:
        rendered_lines.append((heading, True, 11))
        if headers:
            header_text = " | ".join(str(h) for h in headers)
            rendered_lines.append((header_text[:108], True, 8))
            rendered_lines.append(("-" * min(108, max(24, len(header_text))), False, 8))
        for row in rows:
            row_text = " | ".join(str(cell) for cell in row)
            rendered_lines.append((row_text[:108], False, 8))
        rendered_lines.append(("", False, 9))

    for idx in range(0, max(1, len(rendered_lines)), lines_per_page):
        chunk = rendered_lines[idx : idx + lines_per_page]
        cmds: list[str] = ["BT"]
        y = 760
        for text_val, is_bold, font_size in chunk:
            if text_val:
                font_ref = "/F2" if is_bold else "/F1"
                cmds.append(f"{font_ref} {font_size} Tf")
                cmds.append(f"1 0 0 1 42 {y} Tm")
                cmds.append(f"({_escape_pdf_text(text_val)}) Tj")
            y -= 14
        cmds.append("ET")
        pages_commands.append(cmds)

    objects: list[bytes] = []
    # 1: Catalog, 2: Pages placeholder, 3: F1 Helvetica, 4: F2 Helvetica-Bold
    objects.append(b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n")
    page_obj_nums = []
    next_obj = 5
    page_entries: list[tuple[int, int, bytes]] = []
    for cmds in pages_commands:
        stream_bytes = ("\n".join(cmds) + "\n").encode("latin-1", errors="replace")
        page_id = next_obj
        content_id = next_obj + 1
        next_obj += 2
        page_obj_nums.append(page_id)
        page_entries.append((page_id, content_id, stream_bytes))

    kids_str = " ".join(f"{pid} 0 R" for pid in page_obj_nums)
    objects.append(
        f"2 0 obj\n<< /Type /Pages /Kids [{kids_str}] /Count {len(page_obj_nums)} >>\nendobj\n".encode(
            "ascii"
        )
    )
    objects.append(
        b"3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n"
    )
    objects.append(
        b"4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n"
    )

    for page_id, content_id, stream_bytes in page_entries:
        objects.append(
            f"{page_id} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
            f"/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents {content_id} 0 R >>\nendobj\n".encode(
                "ascii"
            )
        )
        header = f"{content_id} 0 obj\n<< /Length {len(stream_bytes)} >>\nstream\n".encode(
            "ascii"
        )
        objects.append(header + stream_bytes + b"endstream\nendobj\n")

    out = bytearray(b"%PDF-1.4\n")
    offsets: list[int] = [0]
    for obj in objects:
        offsets.append(len(out))
        out.extend(obj)

    xref_pos = len(out)
    out.extend(f"xref\n0 {len(offsets)}\n".encode("ascii"))
    out.extend(b"0000000000 65535 f \n")
    for off in offsets[1:]:
        out.extend(f"{off:010d} 00000 n \n".encode("ascii"))
    out.extend(
        f"trailer\n<< /Size {len(offsets)} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode(
            "ascii"
        )
    )
    return bytes(out)
