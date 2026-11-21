/** A Markdown file imported `with { type: 'text' }`, which Bun gives as its text. */
declare module '*.md' {
  const text: string
  export default text
}
