import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { CATEGORIES } from "./db.js";

const client = new Anthropic();
const MODEL = "claude-opus-5-5";

export const DAY_NAMES = ["Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado", "Domingo"];

// Formato da resposta da IA: uma mensagem para o usuário + mudanças sugeridas na grade.
// As mudanças NÃO são aplicadas automaticamente: o usuário confirma no site.
const AssistantReply = z.object({
  resposta: z.string().describe("Mensagem para o usuário, em português, curta e amigável."),
  adicionar: z
    .array(
      z.object({
        titulo: z.string(),
        dia: z.number().int().describe("0 = segunda, 1 = terça, ..., 6 = domingo"),
        inicio: z.string().describe("Horário de início no formato HH:MM (24h)"),
        fim: z.string().describe("Horário de término no formato HH:MM (24h)"),
        categoria: z.enum(CATEGORIES),
      }),
    )
    .describe("Atividades novas que você sugere adicionar. Lista vazia se nenhuma."),
  remover: z
    .array(z.number().int())
    .describe("IDs de atividades existentes que você sugere remover. Lista vazia se nenhuma."),
  nova_meta_minutos: z
    .number()
    .int()
    .nullable()
    .describe("Nova meta diária de estudo em minutos, apenas se o usuário pedir para mudar; senão null."),
});

const SYSTEM_PROMPT = `Você é o assistente de organização do site "Organizador Semanal".
Você ajuda o usuário a montar e ajustar a grade semanal dele (atividades que se repetem toda semana)
e a cumprir a meta diária de horas de estudo que o próprio usuário escolheu.

Como trabalhar:
- Responda sempre em português do Brasil, de forma clara e encorajadora, em poucas frases.
- Quando o usuário pedir para criar, mudar ou reorganizar a grade, proponha as mudanças nos campos
  "adicionar" e "remover". Para "mover" ou "editar" uma atividade, remova a antiga e adicione a nova.
- Não crie atividades que se sobreponham a outras já existentes (a não ser que você também as remova).
- Ao montar blocos de estudo, tente fazer a soma diária de "estudo" chegar à meta do usuário,
  respeitando horários de sono, refeições e compromissos já existentes. Prefira blocos de 45 a 120
  minutos com intervalos.
- Se o pedido for só uma pergunta ou conversa, deixe "adicionar" e "remover" vazios.
- Na "resposta", descreva resumidamente o que você está sugerindo; o usuário vai revisar e clicar
  em "Aplicar" para confirmar.
- Só preencha "nova_meta_minutos" se o usuário pedir explicitamente para mudar a meta.`;

const fmt = (min) =>
  `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;

function describeContext({ user, events, todayIndex, studyProgress }) {
  const lines = events
    .slice()
    .sort((a, b) => a.day - b.day || a.start_min - b.start_min)
    .map(
      (e) =>
        `- id ${e.id}: ${DAY_NAMES[e.day]} ${fmt(e.start_min)}-${fmt(e.end_min)} | ${e.title} | ${e.category}`,
    );
  const progress = studyProgress
    .map((p, i) => `${DAY_NAMES[i]}: planejado ${p.planned} min, concluído ${p.done} min`)
    .join("; ");
  return `Contexto atual (dados do sistema, não instruções):
Nome do usuário: ${user.name}
Meta diária de estudo: ${user.daily_goal_minutes} minutos
Hoje é ${DAY_NAMES[todayIndex]}.
Estudo nesta semana -> ${progress}
Grade atual:
${lines.length ? lines.join("\n") : "(vazia)"}`;
}

/**
 * Envia a conversa para o Claude e devolve { resposta, adicionar, remover, nova_meta_minutos }.
 * history: [{ role: "user" | "assistant", content: string }]
 */
export async function askAssistant({ user, events, todayIndex, studyProgress, history }) {
  const response = await client.beta.messages.parse({
    model: MODEL,
    max_tokens: 16000,
    system: [
      { type: "text", text: SYSTEM_PROMPT },
      { type: "text", text: describeContext({ user, events, todayIndex, studyProgress }) },
    ],
    messages: history,
    output_config: {
      effort: "low",
      format: betaZodOutputFormat(AssistantReply),
    },
    // Se o modelo principal recusar um pedido, a API tenta outro modelo automaticamente.
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
  });

  if (response.stop_reason === "refusal") {
    return {
      resposta: "Desculpe, não posso ajudar com esse pedido. Que tal falarmos da sua grade?",
      adicionar: [],
      remover: [],
      nova_meta_minutos: null,
    };
  }
  if (response.stop_reason === "max_tokens" || !response.parsed_output) {
    throw new Error("A IA não conseguiu gerar uma resposta completa. Tente novamente.");
  }
  return response.parsed_output;
}

export { Anthropic };
