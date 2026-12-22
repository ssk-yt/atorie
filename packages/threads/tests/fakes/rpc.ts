import * as v from 'valibot'

const fieldsSchema = v.record(v.string(), v.unknown())
export type Fields = v.InferOutput<typeof fieldsSchema>
const messageSchema = v.object({
  id: v.optional(v.number()),
  method: v.optional(v.string()),
  params: v.optional(fieldsSchema, {}),
  result: v.optional(fieldsSchema, {})
})

const write = (message: object) => process.stdout.write(`${JSON.stringify(message)}\n`)

/** One side of a CLI's JSON-RPC over stdin and stdout, for the stand-ins beside this file. */
export function serve(
  on: (method: string, params: Fields, reply: (result: object) => void) => Promise<void>
) {
  const waiting = new Map<number, (result: Fields) => void>()
  let next = 1000
  void (async () => {
    for await (const line of console) {
      const { id, method, params, result } = v.parse(
        v.pipe(v.string(), v.parseJson(), messageSchema),
        line
      )
      if (method === undefined) waiting.get(id ?? -1)?.(result)
      else void on(method, params, (answer) => write({ id, result: answer }))
    }
    process.exit(0)
  })()
  return {
    notify: (method: string, params: object) => write({ method, params }),
    ask(method: string, params: object): Promise<Fields> {
      const id = next++
      return new Promise((resolve) => {
        waiting.set(id, resolve)
        write({ id, method, params })
      })
    }
  }
}

const textsSchema = v.array(v.object({ text: v.optional(v.string(), '[image]') }))
/** The words of a message's parts. */
export const textOf = (parts: unknown) =>
  v
    .parse(textsSchema, parts)
    .map((part) => part.text)
    .join(' ')
