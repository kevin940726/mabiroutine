// The currencies the shop draws as item art. Every other cost currency is
// text, even when its item has an icon: a cost line drawn as art for all of them
// was more than was asked for. Kept separate from `Cost.tsx` so the coverage test
// can read the map without importing React.
export const CURRENCY_ART: Record<string, string> = {
  gold: "金幣",
  喵幣: "喵幣",
  愛心幣: "愛心幣",
  魔物討伐證明: "魔物討伐證明",
  公會幣: "公會幣",
  "遠征的證明：格里斯貝恩團隊副本": "遠征的證明：格里斯貝恩團隊副本",
  深淵的魔石: "深淵的魔石",
  變異的深淵化石: "變異的深淵化石",
};
