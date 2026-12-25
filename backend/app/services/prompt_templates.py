from __future__ import annotations

import re
from typing import Any

SUMMARY_STYLES: dict[str, dict[str, str]] = {
    "auto": {
        "name": "智能自动匹配（推荐）",
        "description": "自动结合视频平台、标题、时长与内容特征，匹配最合适的总结风格",
        "instruction": "",
    },
    "concise": {
        "name": "核心精简摘要",
        "description": "适合：资讯快报、发布会点评、热点分析、短视频｜30秒速览核心结论，去除铺垫",
        "instruction": (
            "请撰写一份简洁高效的核心摘要：\n"
            "1. 开头用 2~3 句话概括视频核心主题与最终结论；\n"
            "2. 用项目符号提炼 3~6 个最关键的观点或论据；\n"
            "3. 去除口水话和重复铺垫，重点突出、直击要害。"
        ),
    },
    "detailed": {
        "name": "结构化详细笔记",
        "description": "适合：深度长视频、播客访谈、科普纪录片、书评/行业分析｜保留论据与案例，适合知识沉淀",
        "instruction": (
            "请撰写一份结构清晰、内容详实的 Markdown 知识笔记：\n"
            "1. 开头提供「内容概览」与「核心结论」；\n"
            "2. 按视频逻辑划分为清晰的二级/三级标题章节，完整保留关键观点、方法论、数据与典型案例；\n"
            "3. 结尾总结「关键收获 / 行动建议」。"
        ),
    },
    "outline": {
        "name": "分章节时间轴大纲",
        "description": "适合：1小时+录播、直播回放、公开课、多产品横评｜按时间顺序生成目录，方便空降跳转",
        "instruction": (
            "请严格按照视频播放的时间先后顺序，整理一份分章节时间轴大纲：\n"
            "1. 先给出整体主题简介；\n"
            "2. 每个主要段落以时间点和主题命名，简要列出该时间段内的核心内容与转折点；\n"
            "3. 适合读者对照时间轴快速跳转回顾原视频。"
        ),
    },
    "study": {
        "name": "学习 / 教程复盘笔记",
        "description": "适合：编程/软件实操教程、网课、论文精读｜梳理概念与步骤，总结易错点并附自测题",
        "instruction": (
            "请将视频内容整理为一份高质量的学习与复盘笔记：\n"
            "1. 梳理「核心概念与背景」；\n"
            "2. 用编号步骤或表格整理「方法 / 操作流程 / 核心公式或代码要点」；\n"
            "3. 单独列出「常见误区 / 注意事项」；\n"
            "4. 结尾附 2~3 道用于检验理解的自测思考题（含简明答案）。"
        ),
    },
    "social": {
        "name": "口语化 / 干货提炼",
        "description": "适合：抖音口播、职场/理财/生活经验、避坑指南｜轻松易读，突出实用干货与金句",
        "instruction": (
            "请用自然流畅、通俗易懂的语言提炼视频干货：\n"
            "1. 开头给出吸睛的一句话亮点总结；\n"
            "2. 分点列出最实用的干货建议与避坑指南；\n"
            "3. 摘录视频中有价值的「金句 / 亮眼观点」。"
        ),
    },
    "custom": {
        "name": "自定义 Prompt",
        "description": "适合：有固定输出格式需求时｜如提取工具/书单表格、整理面试 Q&A 或双语对照",
        "instruction": "请严格遵循用户的自定义要求，结合视频转写内容生成结构清晰的 Markdown 笔记。",
    },
}


def format_seconds_mmss(seconds: float) -> str:
    sec = max(0, int(seconds))
    h, rem = divmod(sec, 3600)
    m, s = divmod(rem, 60)
    if h > 0:
        return f"{h:02d}:{m:02d}:{s:02d}"
    return f"{m:02d}:{s:02d}"


def build_summary_prompts(
    title: str,
    author: str,
    platform: str,
    duration: float,
    transcript_text: str,
    style: str = "detailed",
    custom_prompt: str = "",
    enable_timestamps: bool = True,
    enable_screenshots: bool = True,
    max_screenshots: int = 6,
    available_screenshot_labels: list[str] | None = None,
) -> tuple[str, str]:
    style_meta = SUMMARY_STYLES.get(style, SUMMARY_STYLES["detailed"])
    style_instruction = style_meta["instruction"]
    if custom_prompt and custom_prompt.strip():
        if style == "custom":
            style_instruction = custom_prompt.strip()
        else:
            style_instruction = f"{style_instruction}\n\n额外要求：\n{custom_prompt.strip()}"

    duration_label = format_seconds_mmss(duration) if duration > 0 else "未知"

    format_rules: list[str] = [
        "使用规范的中文 Markdown 排版，善用标题层级、加粗、列表、引用块或表格增强可读性。",
        "严格忠实于视频转写内容，不要编造视频中未提及的事实或数据；对于语音转写可能存在的同音错别字，可结合上下文合理修正。",
        "直接输出最终笔记正文，不要输出思考过程，也不要用 ```markdown 代码块包裹整篇输出。",
    ]

    if enable_timestamps:
        format_rules.append(
            f"在每个主要章节标题或关键知识点旁，请使用方括号时间戳标记原片位置（格式严格为 [MM:SS] 或 [HH:MM:SS]，且必须落在 00:00 至 {duration_label} 范围内）。"
        )
    else:
        format_rules.append("无需在正文中插入时间戳标记。")

    if enable_screenshots:
        if available_screenshot_labels:
            joined = "、".join(available_screenshot_labels)
            example = available_screenshot_labels[0]
            format_rules.append(
                f"当前视频已有可直接复用的已截取关键帧时间点：{joined}。请从上述已有时间点中选择与段落最匹配的位置，单独另起一行插入占位符（格式严格为 Screenshot-[MM:SS]，例如 Screenshot-[{example}]，不要加星号、反引号或列表符号），务必优先复用这些已有时间点，不要编造其他截图时间点。"
            )
        else:
            format_rules.append(
                f"在最适合配图辅助理解的关键讲解点（例如图表、步骤演示、核心概念页面），请单独另起一行插入截图占位符，格式严格为：Screenshot-[MM:SS]（长视频可用 Screenshot-[HH:MM:SS]，不要加星号、反引号或列表符号）。全篇最多插入 {max_screenshots} 个截图占位符，且时间点必须严格在 00:00 至 {duration_label} 之内。"
            )
    else:
        format_rules.append("不要插入任何 Screenshot-[...] 占位符。")

    rules_block = "\n".join(f"- {rule}" for rule in format_rules)

    system_prompt = (
        "你是一位专业、严谨的 AI 视频知识笔记助手。你的任务是根据带时间戳的视频转写文本，提炼并生成高质量的结构化 Markdown 笔记。\n\n"
        f"### 输出风格要求\n{style_instruction}\n\n"
        f"### 格式与约束\n{rules_block}"
    )

    plat_label = "哔哩哔哩 (Bilibili)" if platform == "bilibili" else "抖音 (Douyin)"
    user_prompt = (
        f"视频标题：{title}\n"
        f"平台：{plat_label}\n"
        f"作者：{author or '未知'}\n"
        f"总时长：{duration_label}\n\n"
        f"以下是带时间戳的视频字幕/转写内容：\n"
        f"---\n{transcript_text}\n---\n\n"
        "请开始生成结构化 Markdown 笔记："
    )
    return system_prompt, user_prompt


def build_chunk_summary_prompts(
    title: str,
    chunk_index: int,
    total_chunks: int,
    chunk_text: str,
) -> tuple[str, str]:
    system_prompt = (
        "你是一位视频内容分析助手。当前正在对一段长视频的分段字幕进行提炼。\n"
        "请保留该分段内的所有重要观点、案例、步骤、数据与对应的原始时间戳 [MM:SS] / [HH:MM:SS]，"
        "去除冗余口语，输出精炼的结构化分段要点（中文 Markdown）。直接输出正文，不要输出思考过程。"
    )
    user_prompt = (
        f"视频标题：{title}\n"
        f"当前片段：第 {chunk_index}/{total_chunks} 段\n\n"
        f"字幕内容：\n---\n{chunk_text}\n---\n\n"
        "请提炼本段核心内容（保留时间戳）："
    )
    return system_prompt, user_prompt


_STUDY_RE = re.compile(
    r"教程|课程|课前|课后|零基础|零到|入门|实战|全栈|保姆级|手把手|教学|精读|论文|源码|算法|"
    r"考研|考公|四六级|雅思|托福|语法|编程|代码|部署|配置指南|复习|笔记|刷题|"
    r"第\s*\d+\s*[课节讲章集]|(?:^|\s)\d+\.\d+[-—\s]",
    re.IGNORECASE,
)
_OUTLINE_RE = re.compile(
    r"录播|直播回放|回放|公开课|完整版|全程|峰会|发布会全程|横评|对比测评|合集|播客全集",
    re.IGNORECASE,
)
_SOCIAL_RE = re.compile(
    r"干货|避坑|秘诀|蒙题|抢分|技巧|经验分享|忠告|建议|职场|副业|理财|好物|种草|清单|踩坑|vlog",
    re.IGNORECASE,
)
_CONCISE_RE = re.compile(
    r"快报|速看|速览|一分钟|新闻|点评|热点|提前看|烂梗|吐槽|官宣|辟谣",
    re.IGNORECASE,
)


def detect_best_style(
    title: str,
    platform: str = "",
    duration: float = 0.0,
    transcript_sample: str = "",
) -> tuple[str, str]:
    """Automatically choose the most appropriate summary style from video metadata and opening transcript."""
    t = (title or "").strip()
    sample = f"{t} {(transcript_sample or '')[:300]}"

    # 1. Courses, tutorials, exams, coding walkthroughs -> study
    if _STUDY_RE.search(t):
        return "study", "识别为教程/课程学习类视频"

    # 2. Very long recordings, livestreams, multi-product comparisons -> outline
    if duration >= 2400 or _OUTLINE_RE.search(t):
        return "outline", "识别为长时长录播/多章节视频"

    # 3. Tips, practical experience, Douyin talk clips -> social
    if _SOCIAL_RE.search(t) or (platform == "douyin" and 0 < duration <= 480):
        return "social", "识别为干货经验/口播分享类视频"

    # 4. Short videos or news/commentary bites -> concise
    if (0 < duration <= 180) or _CONCISE_RE.search(t):
        return "concise", "识别为短时长/资讯速览类视频"

    # 5. Secondary check on transcript opening for instructional language
    if re.search(r"这节课|本节课|同学们|给大家演示|第一步|教程", sample):
        return "study", "识别为教学讲解类视频"

    # 6. Default for medium/long informative videos -> detailed
    return "detailed", "识别为深度讲解/知识类视频"


def get_style_catalog() -> list[dict[str, Any]]:
    return [
        {
            "id": key,
            "name": val["name"],
            "description": val["description"],
        }
        for key, val in SUMMARY_STYLES.items()
    ]
