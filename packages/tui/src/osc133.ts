/**
 * OSC 133（shell prompt 标记）常量。
 *
 * 这些转义序列在 tui 的三个渲染器（layout / alt-screen / main-screen）和
 * coding-agent 的 user/assistant message 组件里各写了一份，字符串稍有出入就会
 * 出现“某些终端能识别、某些终端残留标记”的问题。这里作为唯一来源。
 */
export const OSC133_ZONE_START = "\x1b]133;A\x07";
export const OSC133_ZONE_END = "\x1b]133;B\x07";
export const OSC133_ZONE_FINAL = "\x1b]133;C\x07";

/** 行首连续出现的 A/B/C 区域标记。 */
export const OSC133_ZONE_PREFIX = /^(?:\x1b\]133;[ABC](?:\x07|\x1b\\))+/;

/** 行首的 prompt 开始标记。 */
export const OSC133_PROMPT_START = /^\x1b\]133;A(?:\x07|\x1b\\)/;
