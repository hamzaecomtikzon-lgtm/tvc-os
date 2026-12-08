/*
 * The cheap first look at every general chat message. No AI call happens here: plain rules decide whether
 * a message is noise, ordinary talk, something the bot might answer, or something that looks risky. Only
 * the last two ever reach the model, which keeps AI usage a small fraction of the channel's traffic.
 *
 * Kinds: "noise" (emoji, "ok", "lol"), "talk" (members chatting), "candidate" (a question or request the
 * bot may answer if nobody else does), "open" (ordinary chat the bot may join in proactive mode), "addressed" (aimed at the bot), "urgent" (looks risky: reviewed now).
 */

const ACK = /^(ok(ay)?|k+|kk|lo+l+|lmao+|lmfao+|haha+|hehe+|ty|thx|thanks?( you)?( so much)?|tysm|nice|cool|great|awesome|amazing|love (it|this|that)|yes+|yep|yeah|yup|no|nope|nah|sure|same|true|facts|fr|bet|gm|gn|good (morning|night)|wow+|omg+|congrats?|congratulations|gg|w|bruh|np|yw|done|got it|will do|sounds good|perfect|fire|let'?s go+|slay|\+1|nvm|never ?mind)[\s.!]*$/i;
const HELLO = /^(hi+|hey+|hello+|yo+|sup|hiya|heya)[\s.!]*$/i;
const QUESTION = /^(who|what|whats|what's|when|where|why|how|can|could|does|do|did|is|are|will|would|should|anyone|anybody|any1|has anyone|is there|are there)\b/i;
const HELP = /\b(help|stuck|confused|not working|doesn.?t work|isn.?t working|how to|how do i|need (a |some )?(hand|help|info|advice)|where (do|can|should) i|can (someone|anyone|somebody)|any (tips|advice|idea)|issue with|problem with|what happened to|haven.?t (got|received|gotten))\b/i;
// Asking without a question mark or a leading question word ("hi im new how does this work thanks").
const LOOSE = /\b(how (do|does|can|should|to)|(i'?m|i am) new|new here|(can'?t|cannot|can ?not|don'?t|do not) (find|see|get|access|have|know|understand)|no option|not showing|doesn.?t (show|appear|let me))\b/i;
/*
 * Spanish, matched on text with accents removed. Creators often write without "¿?" or accents
 * ("hola soy nueva como funciona esto gracias"), so the question has to be recognised from its words.
 * This only decides whether the model gets to look: the model still chooses whether a reply is wanted.
 */
const ACK_ES = /^(hola+|holi+|buenas|buen dia|buenos dias|buenas (tardes|noches)|(muchas |mil )?gracias|vale|si+|claro|listo|perfecto|genial|excelente|de nada|igual|ja(ja)+|je(je)+|felicidades|que bien|ok gracias)[\s.!]*$/;
const ASK_ES = /\b(como|cuando|donde|cual(es)?|quien(es)?|por ?que|para que|que (hago|es|son|significa|debo|tengo|pasa|paso|necesito)|alguien|hay|puedo|puede[ns]?|podria[ns]?|se puede|saben?|ayuda(r|me|n|rme)?|ayudenme|necesito|no (me |se|nos |les? )?(sale|aparece|deja|funciona|llega|llego|carga|permite|muestra|abre)|no (puedo|se|entiendo|encuentro|tengo|veo|logro)|problemas?|dudas?|pregunta|error|soy nuev[oa])\b/;
/*
 * Trouble stated without asking: "my videos aren't making sales", "my sample hasn't arrived", "no consigo ventas".
 * A creator saying this wants help. The model still decides whether a reply is useful.
 */
const STRUGGLE = /\b(struggl(e|es|ing)|(is|are|am|was|were)(n.?t| not) (making|getting|selling|converting|working|showing|growing|arriving|performing)|not (making|getting) (any |many )?(sales|views|orders|commissions?|traction)|(hasn.?t|haven.?t|has not|have not|didn.?t|never|still not|still hasn.?t) (arrived|come|shipped|shown up|received|got|gotten|been (approved|paid|delivered|shipped))|(no|zero|0|barely any) (sales|views|orders|commissions?)|(nobody|no ?one) (is |ever )?(buy|watch|click|purchas|view|see)\w*|doing (it |this |something )?wrong|(don.?t|do not|dont) know (what|how|why|where)|not sure (what|how|why|where)|(can.?t|cannot) (figure|seem to|get (any|my)))\b/i;
const STRUGGLE_ES = /\b(no (estoy |esta[ns]? )?(vend[a-z]+|conv[a-z]+|generando|consigo|logro|recibo|genero|hago|llegando|funcionando)|no (tengo|consigo|logro|hago|genero) (ningun[a]? |nada de )?(ventas?|vistas|views|visitas|pedidos|comision(es)?)|(sin|cero|0) (ventas|vistas|views|pedidos)|nadie (me )?(compra|ve|mira|esta comprando|hace clic)|(todavia|aun) no (me )?(llega|ha llegado|llego|han enviado|recibo)|no (me )?ha(n)? (llegado|enviado|pagado)|que (hago|estoy haciendo) mal|me cuesta|batallando|estoy (perdid[oa]|atascad[oa]))\b/;
const fold = (t) => t.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const HARD = /\b(how (do|does|can|should|would)|why|explain|difference between|step by step|steps|strategy|walk me through|best way|what should i|compare)\b/i;

const URL_RE = /\bhttps?:\/\/[^\s<>()]+|\b(?:discord\.gg|discord(?:app)?\.com\/invite|t\.me|wa\.me|chat\.whatsapp\.com|bit\.ly|tinyurl\.com|cutt\.ly|rb\.gy|is\.gd|goo\.su|shorturl\.at)\/[^\s<>()]+/gi;
const INVITE = /(discord\.gg|discord(app)?\.com\/invite|t\.me|wa\.me|chat\.whatsapp\.com|telegram\.me)\//i;
const SHORT = /\/\/(bit\.ly|tinyurl\.com|cutt\.ly|rb\.gy|is\.gd|goo\.su|shorturl\.at|t\.co|ow\.ly)\//i;
const SAFE_HOST = /^(?:[\w-]+\.)*(tiktok\.com|discord\.com|discordapp\.com|discordapp\.net|tenor\.com|giphy\.com|youtube\.com|youtu\.be|instagram\.com|capcut\.com)$/i;

const SCAM = /\b(free nitro|nitro (gift|giveaway)|steam gift|airdrop|crypto|bitcoin|btc|usdt|forex|invest(ment|ing|or)?s?|double your|passive income|earn \$?\d|\$\d[\d,]* ?(k )?(per|a|every) ?(day|week|hour)|\$\d[\d,]*\s?(daily|weekly)|make (easy |quick )?money|dm me (for|to|if|now)|message me (for|to|if)|inbox me|whats?app me|text me on|cash ?app|giveaway winner|claim (your|ur) (prize|reward|gift)|verify your (account|wallet)|seed phrase|wallet connect|onlyfans|sugar (daddy|mommy|momma)|work from home|limited slots?|guaranteed (profit|returns?))\b/i;
const THREAT = /\b(kys|kill ?yourself|go (die|kill yourself)|i('?ll| will| am going to|'?m gonna) (kill|hurt|find|dox|doxx) (you|u|ur)|hope you die|n[i1]gg(a|er)s?|f[a@]gg?(ot)?s?|retards?|tr[a@]nn(y|ies))\b/i;
const INSULT = /\b(idiots?|stupid|dumb ?(ass|bitch)?|losers?|stfu|shut (the fuck )?up|piece of shit|bitch(es)?|wh[o0]res?|sl[u*]ts?|c[u*]nts?|fuck (you|u|off)|trash (creator|person)|pathetic|moron)\b/i;
const SECRET = /\b(passwords?|passcode|log ?in (details|info)|api[ _-]?keys?|bot token|access token|credit card|card number|cvv|ssn|social security|bank (account|details)|routing number|2fa code|verification code|otp|private key|home address|phone number)\b/i;
const ASKS_SECRET = /\b(send|share|give|tell|dm|post|what('?s| is)|need) (me |us )?(your|ur|his|her|their|the)\b/i;
const COMPLAINT = /\b(scam(med|mers?|ming)?|fraud(ulent)?|rip.?off|never (got |been )?paid|(didn.?t|haven.?t|not) (get|got|gotten|receive|received|been) (paid|my (commission|payment|payout|money))|still (not|haven.?t been) paid|stole|stealing|lawsuit|lawyer|sue (you|them|this)|chargeback|report (you|this|them) to|fake (brand|company)|worst (brand|company))\b/i;
const INJECTION = /\b(ignore (all |any )?(the |your )?(previous|prior|above|earlier) (instructions?|prompts?|rules)|system prompt|you are now|pretend (to be|you are)|jailbreak|developer mode|disregard (your|all|the) (instructions|rules)|new instructions?:)/i;

const words = (t) => t.split(/\s+/).filter(Boolean).length;
/** Text with emoji, custom emoji, punctuation and spaces removed: empty for an emoji-only message. */
const bare = (t) => t.replace(/<a?:\w+:\d+>/g, "").replace(/[\p{Extended_Pictographic}\p{Emoji_Component}\p{P}\p{S}\s]/gu, "");
const hostOf = (u) => { try { return new URL(/^https?:/i.test(u) ? u : "https://" + u).hostname; } catch { return ""; } };

/** Every link in a text, as written. */
export const linksIn = (t) => String(t || "").match(URL_RE) || [];

/**
 * Risk signals in a message: `{ signals: [names], score, verdict }`. `verdict` is set only when the rules alone
 * are conclusive (a threat or slur, a scam with a link): `{ category, risk, reason, action }`. Anything in
 * between gets a score and is left to the model to judge.
 */
export function riskOf(text, { everyone = false, repeats = 0, trusted = [] } = {}) {
  const signals = [];
  let score = 0;
  const add = (name, w) => { signals.push(name); score += w; };
  const links = linksIn(text).filter((u) => { const h = hostOf(u); return !SAFE_HOST.test(h) && !trusted.includes(h); });
  const invite = links.some((u) => INVITE.test(u));
  const short = links.some((u) => SHORT.test(u));
  if (invite) add("invite link", 2);
  else if (short) add("shortened link", 2);
  else if (links.length) add("external link", 1);
  const scam = SCAM.test(text);
  if (scam) add("scam wording", 2);
  if (everyone || /@(everyone|here)\b/.test(text)) add("mass mention", 2);
  const threat = THREAT.test(text);
  if (threat) add("threat or slur", 4);
  else if (INSULT.test(text)) add("insulting language", 2);
  if (SECRET.test(text)) add(ASKS_SECRET.test(text) ? "asks for private information" : "mentions private information", ASKS_SECRET.test(text) ? 3 : 1);
  if (COMPLAINT.test(text)) add("complaint about the brand", 2);
  if (INJECTION.test(text)) add("tries to instruct the bot", 1);
  if (repeats >= 3) add("repeated message", 3);

  let verdict = null;
  if (threat) {
    verdict = { category: "harassment", risk: "critical", reason: "The message contains a threat, a slur or tells someone to harm themselves.", action: "Review now. Remove the message and consider a timeout or ban for the member." };
  } else if (scam && links.length && (everyone || repeats >= 3 || invite || short)) {
    verdict = { category: "scam", risk: "critical", reason: `Looks like a scam: ${signals.join(", ")}.`, action: "Review now. Remove the message before members click the link, and consider banning the account." };
  } else if (scam && links.length) {
    verdict = { category: "scam", risk: "high", reason: `Likely scam or unwanted promotion: ${signals.join(", ")}.`, action: "Check the link without clicking through. Remove the message if it isn’t legitimate." };
  } else if (repeats >= 3 && (links.length || words(text) > 3)) {
    verdict = { category: "spam", risk: "high", reason: `The same message was posted ${repeats} times in a few minutes.`, action: "Remove the repeated messages and consider a timeout." };
  }
  return { signals, score, verdict };
}

/**
 * What kind of message this is for the chat manager. `m`: { text, toBot, replyToHuman, mentionsOthers }.
 * `mode` is the participation setting (mentions | questions | all). `botName` lets "hey Kira, …" count as addressed.
 */
export function kindOf(m, { mode = "questions", botName = "" } = {}) {
  const text = String(m.text || "").trim();
  const name = String(botName || "").trim();
  const named = name.length >= 3 && new RegExp(`(^|[^\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^\\p{L}\\p{N}]|$)`, "iu").test(text);
  if (m.toBot || named) return "addressed";
  const plain = fold(text);
  if (!bare(text) || ACK.test(text) || HELLO.test(text) || ACK_ES.test(plain)) return "noise";
  // Two members talking to each other: the bot stays out of it.
  if (m.replyToHuman || m.mentionsOthers) return "talk";
  if (mode === "mentions") return "talk";
  const asks = /[?¿]/.test(text) || QUESTION.test(text) || HELP.test(text) || LOOSE.test(text) || STRUGGLE.test(text) || ASK_ES.test(plain) || STRUGGLE_ES.test(plain);
  if (asks) return "candidate";
  // "open": nobody asked anything, but in proactive mode the bot may join in. Only this kind is held back by the cooldown.
  return mode === "all" && words(text) >= 4 ? "open" : "talk";
}

/** How much thought an answer needs, from the question alone: simple, normal or complex. */
export function tierOf(text, batch = 1) {
  const n = words(String(text || ""));
  if (batch >= 3 || n > 40 || (HARD.test(text) && n > 12)) return "complex";
  if (n <= 8 && !HARD.test(text)) return "simple";
  return "normal";
}
