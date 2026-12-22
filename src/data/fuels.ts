// The five main fuels, in the order they stack on the chart. Text is short, plain and neutral on purpose.
// Colours are CSS variables from global.css, so they follow light and dark mode.
export const fuels = [
  { key: "nuclear", label: "Nuclear", c: "var(--nuc)",
    text: "Splitting uranium atoms makes heat. The heat boils water, and the steam spins a generator. It runs day and night at Bruce, Darlington and Pickering." },
  { key: "hydro", label: "Hydro", c: "var(--hyd)",
    text: "Moving water spins the generator. Niagara Falls is the famous spot. Some dams can hold water back and let it go when we need more power." },
  { key: "gas", label: "Natural gas", c: "var(--gas)",
    text: "Burning gas spins the generator. Gas plants can speed up fast, so they help when demand jumps. Burning gas also releases carbon dioxide." },
  { key: "wind", label: "Wind", c: "var(--wind)",
    text: "Wind turns the blades, and the blades spin a generator. Output goes up and down with the weather, so I forecast it." },
  { key: "solar", label: "Solar", c: "var(--sol)",
    text: "Panels turn sunlight straight into electricity. No sun, no power. This number is big solar farms only, not panels on roofs." },
] as const;
export const other = { key: "other", label: "Other", c: "var(--off)" } as const;
