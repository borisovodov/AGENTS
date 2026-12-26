import { Plugin } from "@opencode/plugin"

const REVIEW_AGENT = "reviewer"

function lastReviewText(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (message.type !== "assistant") continue
    const text = (message.content ?? [])
      .filter((part) => part.type === "text" && part.text?.trim())
      .map((part) => part.text.trim())
      .join("\n\n")
    if (text) return text
  }
  return ""
}

export default Plugin.define({
  id: "review-subagent",
  async setup(ctx) {
    await ctx.tool.transform((editor) => {
      editor.add({
        name: "review",
        description:
          "Запускает встроенную команду /review в отдельной дочерней сессии с агентом reviewer и возвращает текст ревью. target — ветка, коммит или PR; пусто — незакоммиченные изменения.",
        input: {
          type: "object",
          properties: {
            target: {
              type: "string",
              description: "Ветка, коммит или PR для /review; пусто — незакоммиченные изменения",
            },
          },
          additionalProperties: false,
        },
        options: { codemode: false },
        execute: async (raw, context) => {
          if (context.signal.aborted) throw new Error("Ревью отменено")
          const target = typeof raw?.target === "string" ? raw.target.trim() : ""
          const parent = await ctx.session.get({ sessionID: context.sessionID })
          const child = await ctx.session.create({
            parentID: context.sessionID,
            agent: REVIEW_AGENT,
            title: target ? `Ревью: ${target}` : "Ревью изменений",
            ...(parent.model ? { model: parent.model } : {}),
          })

          let onAbort
          const aborted = new Promise((_, reject) => {
            onAbort = () => {
              void ctx.session.interrupt({ sessionID: child.id }).catch(() => {})
              reject(new Error("Ревью отменено"))
            }
            context.signal.addEventListener("abort", onAbort, { once: true })
          })

          try {
            await context.progress({ status: target ? `review ${target}` : "review" })
            await ctx.session.command({ sessionID: child.id, name: "review", text: target })
            await Promise.race([ctx.session.wait({ sessionID: child.id }), aborted])
            const messages = await ctx.session.context({ sessionID: child.id })
            const text = lastReviewText(messages)
            if (!text) throw new Error(`Ревью не вернуло ответ (сессия ${child.id})`)
            return { content: text, metadata: { sessionID: child.id } }
          } finally {
            context.signal.removeEventListener("abort", onAbort)
          }
        },
      })
    })
  },
})
