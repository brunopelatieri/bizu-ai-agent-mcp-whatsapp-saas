const usd = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 4,
});

/** Custo de IA é em dólar, a moeda em que os provedores cobram. */
export const formatUsd = (value: number) => usd.format(value);

export const formatCount = (value: number) => value.toLocaleString("pt-BR");

/** `AAAA-MM-DD` (dia em UTC) em `DD/MM/AAAA`, sem passar por fuso. */
export const formatUtcDay = (day: string) => day.split("-").reverse().join("/");
