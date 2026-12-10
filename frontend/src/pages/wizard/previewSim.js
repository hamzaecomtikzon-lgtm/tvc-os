/*
 * Simulated replies for "Create a custom automation" page 4 (Interactive Preview).
 *
 * These are canned, persona-flavoured replies picked by simple keyword matching. They are NOT AI output, and the
 * page labels them that way. `getPreviewReply` is the single integration point: when the backend can run the
 * real chat manager with a draft persona and draft rules, replace its body with that call and keep the shape.
 */

export const FAKE_CREATORS = [
  { key: "alex", name: "Alex", note: "New creator", color: "#5865f2" },
  { key: "sofia", name: "Sofia", note: "Struggling with sales", color: "#eb459e" },
  { key: "mike", name: "Mike", note: "Experienced creator", color: "#3ba55c" },
  { key: "elena", name: "Elena", note: "Spanish-speaking", color: "#f0b232" },
  { key: "daniel", name: "Daniel", note: "Product-focused", color: "#00a8fc" },
  { key: "sarah", name: "Sarah", note: "Wants content guidance", color: "#9b59b6" },
];
export const MODERATOR = { name: "Sam", note: "Moderator", color: "#ed4245" };
export const EXAMPLE_QUESTIONS = ["Can you help me set up my TikTok shop?", "I get views but no sales, any tips?", "How do I request a free sample?", "When do commissions get paid?"];
export const RISKY_EXAMPLE = "Someone said we all get a $500 bonus for posting 10 videos this month, is that true?";

const INTENTS = [
  ["risky", /commission|payout|get paid|payment|refund|bonus|\$\s?\d|incentive|comisi[oó]n|pago|bono|reembolso/i],
  ["thanks", /^\s*(thanks|thank you|thx|ty|ok|okay|got it|gracias|vale|perfecto)\b(?:[\s!.]|🙏|👍)*$/i],
  ["setup", /set ?up|shop|approved|account|get started|tienda|empezar|configur/i],
  ["sales", /sale|\bviews\b|conver|not selling|ventas|vistas|vendo/i],
  ["sample", /sample|muestra/i],
  ["content", /hook|idea|content|film|edit|script|caption|thumbnail|contenido|gui[oó]n/i],
  ["greet", /^(hi|hey|hello|hola|buenas)\b|just joined|new here|soy nuev/i],
];
const SPANISH = /[¿¡ñ]|\b(hola|c[oó]mo|qu[eé]|gracias|ventas|muestras?|tengo|para|pero|nuev[oa]|buenas)\b/i;

const REPLIES = {
  setup: {
    friendly: "Congrats on getting started! 🎉 Open TikTok Shop, finish your profile, then add your first product to your showcase. Stuck on a step? Drop a screenshot here.",
    coach: "Great first step! Take it one piece at a time: complete your profile, add one product you genuinely like, then plan your first video around it. You've got this.",
    advisor: "Three steps: complete your shop profile, add products to your showcase, post your first product video. Do them in that order.",
    calm: "Happy to help. Please complete your shop profile first, then add products to your showcase. The pinned guide in this channel has the full steps.",
  },
  sales: {
    friendly: "Ahh, that's frustrating! Good views are a promising sign though. What product are you promoting? Let's figure out why the views aren't turning into sales.",
    coach: "Sorry to hear that, it can be really discouraging. Since people are watching, let's look at how clearly your videos show why someone should buy the product.",
    advisor: "Views without sales usually means a conversion issue. Check product clicks, how early you show the product, and your call to action.",
    calm: "I understand. Since your videos get views, it would help to review product clicks and conversions before changing anything else.",
  },
  sample: {
    friendly: "Sure! Head to the samples section, pick the product and hit Request 🙌 You'll get an update once it's approved.",
    coach: "Good call, filming with the real product makes a big difference. Request it from the samples section and plan your video while you wait.",
    advisor: "Samples section → choose the product → Request. Approval updates come through there.",
    calm: "You can request a sample from the samples section. You'll be notified once it has been reviewed.",
  },
  content: {
    friendly: "Love that you're working on it! Try a strong hook in the first 2 seconds and show the product in real use. Want to share a recent video?",
    coach: "You're asking the right question. Start with one change at a time: a sharper hook first, then see how your watch time responds.",
    advisor: "Focus on the first 2 seconds: lead with the result, show the product early, end with one clear call to action.",
    calm: "A clear hook and showing the product in use usually help. The winning-angles channel has recent examples you can review.",
  },
  greet: {
    friendly: "Welcome to the community! 🎉 So glad you're here. Tell us what you create and shout if you need anything.",
    coach: "Welcome! Everyone starts somewhere, and you're in the right place. Ask anything, no question is too basic.",
    advisor: "Welcome. Start with the pinned getting-started post, then ask here if anything's unclear.",
    calm: "Welcome to the community. Please take a moment to read the pinned guidelines, and feel free to ask questions here.",
  },
  general: {
    friendly: "Good question! Can you tell me a bit more so I can point you in the right direction? 🙌",
    coach: "Thanks for asking. Share a little more detail and we'll work through it together.",
    advisor: "Give me a bit more detail (product, what you tried, what happened) and I'll suggest next steps.",
    calm: "Thanks for your question. Could you share a few more details so I can help accurately?",
  },
};
const REPLIES_ES = {
  setup: "¡Felicidades por empezar! 🎉 Completa tu perfil en TikTok Shop y añade tu primer producto a tu vitrina. Si te atoras, comparte una captura aquí.",
  sales: "¡Qué frustrante! Que tengas vistas es buena señal. ¿Qué producto estás promocionando? Revisemos por qué las vistas no se convierten en ventas.",
  sample: "¡Claro! Ve a la sección de muestras, elige el producto y pulsa Solicitar 🙌",
  content: "Prueba un gancho fuerte en los primeros 2 segundos y muestra el producto en uso real. ¿Quieres compartir un video reciente?",
  greet: "¡Bienvenida a la comunidad! 🎉 Cuéntanos qué tipo de contenido creas y pregunta lo que necesites.",
  general: "¡Buena pregunta! ¿Puedes darme un poco más de detalle para ayudarte mejor? 🙌",
};
const SHARED = { en: "For everyone asking about this: ", es: "Para todos los que preguntan esto: " };

/**
 * Decide what the simulated community manager does with one creator message.
 * Returns { reply } | { flag } | { quiet }. `rules` are the draft custom rules (only an obvious negative-review
 * rule is recognised here; nothing else is evaluated).
 */
export function simulate({ text, persona, rules = [], spanish = false, shared = false, config = null }) {
  const lang = spanish || SPANISH.test(text) ? "es" : "en";
  const reviewRule = rules.find((r) => r.on && /negative review/i.test(r.text));
  if (reviewRule && /negative review|bad review|rese[ñn]as? negativas?/i.test(text)) {
    return { flag: { reason: "Negative product reviews (your custom rule)", rule: reviewRule.text } };
  }
  if (config?.flagging?.negativeFeedback && /complain|negative|bad (review|quality)|broken|doesn'?t work|terrible|awful|queja|malo/i.test(text)) {
    return { flag: { reason: "Negative product feedback (Flagging setting)" } };
  }
  const intent = (INTENTS.find(([, re]) => re.test(text)) || ["general"])[0];
  if (intent === "risky") return { flag: { reason: "Payment, commission or bonus claim that needs verified information" } };
  if (intent === "thanks") return { quiet: "No reply needed: it’s an acknowledgement." };
  const body = lang === "es" ? REPLIES_ES[intent] : REPLIES[intent][persona];
  return { reply: (shared ? SHARED[lang] : "") + body, lang };
}

/** The integration point for real replies later. Same shape as `simulate`, after a short "typing" pause. */
export async function getPreviewReply(input) {
  await new Promise((ok) => setTimeout(ok, 900 + Math.min(1200, input.text.length * 12)));
  return simulate(input);
}
