interface MdastNode {
  type: string
  value?: string
  children?: MdastNode[]
}

// Matches balanced **...** pairs that strict CommonMark left unparsed due to CJK punctuation flanking rules
const CJK_STRONG_RE = /\*\*([^\s*](?:[\s\S]*?[^\s*])?)\*\*/g

function transformChildren(node: MdastNode): void {
  if (!Array.isArray(node.children)) return
  if (node.type === 'code' || node.type === 'inlineCode' || node.type === 'html') return

  const nextChildren: MdastNode[] = []

  for (const child of node.children) {
    if (child.type === 'text' && typeof child.value === 'string' && child.value.includes('**')) {
      const text = child.value
      CJK_STRONG_RE.lastIndex = 0
      let lastIndex = 0
      let match: RegExpExecArray | null
      let matched = false

      while ((match = CJK_STRONG_RE.exec(text)) !== null) {
        matched = true
        if (match.index > lastIndex) {
          nextChildren.push({ type: 'text', value: text.slice(lastIndex, match.index) })
        }
        nextChildren.push({
          type: 'strong',
          children: [{ type: 'text', value: match[1] }],
        })
        lastIndex = match.index + match[0].length
      }

      if (matched) {
        if (lastIndex < text.length) {
          nextChildren.push({ type: 'text', value: text.slice(lastIndex) })
        }
        continue
      }
    }

    transformChildren(child)
    nextChildren.push(child)
  }

  node.children = nextChildren
}

export function remarkCjkStrong() {
  return (tree: MdastNode) => {
    transformChildren(tree)
  }
}
