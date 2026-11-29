"""Recognize common template variables written as bracketed text prompts."""

import re


# Template authors also use ordinary text prompts, including inside shaped
# footers and custom OOXML placeholders. Limit recognition to known names or
# declared document properties so bracketed text in a talk stays literal.
TEMPLATE_PROMPT = re.compile(r"<([^<>\n]{1,64})>|\[([^\[\]\n]{1,64})\]")
AUTHOR_PROMPTS = {
    "author", "author name", "your name", "your full name", "presenter",
    "presenter name", "speaker name", "name des autors", "autor", "autorenname",
    "ihr name", "dein name", "vortragender",
}
BUILTIN_PROMPTS = {
    **dict.fromkeys(("date", "current date", "today", "datum", "heutiges datum"), "{{date}}"),
    **dict.fromkeys(("slide number", "page number", "foliennummer", "seitennummer"), "{{slideNumber}}"),
    **dict.fromkeys(("section name", "section title", "abschnittsname"), "{{section}}"),
}


def prompt_name(text: str) -> str:
    return " ".join(re.split(r"[\s_.-]+", text.casefold().strip())).strip()
