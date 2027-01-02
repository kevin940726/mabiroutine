import { amount } from '../format.ts'

// Fixed 1em unit slot so digits align vertically whether or not 萬/億 is present.
export function Amt({ n }: { n: number | null | undefined }) {
  const [, digits, unit] = amount(n).match(/^([\d.,—]+)(.*)$/)!
  return (
    <>
      {digits}
      <span className="u">{unit}</span>
    </>
  )
}
