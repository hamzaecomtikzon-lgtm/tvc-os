/* Platform marks (Discord, circl, TikTok) used by creator search. */
import { C_BUBBLE } from "../../components/brandmark.jsx";
/* Small platform marks for the source switch (identify the platform only). */
const DiscordMark = () => <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M19.3 5.3A16.6 16.6 0 0 0 15.2 4l-.5 1a15.4 15.4 0 0 0-5.4 0l-.5-1a16.5 16.5 0 0 0-4.1 1.3C2.1 9.2 1.4 13 1.7 16.7a16.7 16.7 0 0 0 5 2.6l1.1-1.7a10.8 10.8 0 0 1-1.7-.8l.4-.3a11.9 11.9 0 0 0 11 0l.4.3c-.5.3-1.1.6-1.7.8l1.1 1.7a16.6 16.6 0 0 0 5-2.6c.4-4.3-.7-8-3-11.4ZM8.5 14.5c-1 0-1.8-.9-1.8-2s.8-2 1.8-2 1.8.9 1.8 2-.8 2-1.8 2Zm7 0c-1 0-1.8-.9-1.8-2s.8-2 1.8-2 1.8.9 1.8 2-.8 2-1.8 2Z" /></svg>;
// The circl mark (the speech-bubble "c" from the logo). The component keeps its internal name.
const KreoMark = () => <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" transform="translate(2 2) scale(1.4286) translate(0 -5)" d={C_BUBBLE} /></svg>;
const TikTokMark = () => <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M16.6 2h-3.3v13.3a2.9 2.9 0 1 1-2.1-2.8V9.1a6.2 6.2 0 1 0 5.4 6.2V8.6a7.7 7.7 0 0 0 4.4 1.4V6.7a4.4 4.4 0 0 1-4.4-4.4Z" /></svg>;

export { DiscordMark, KreoMark, TikTokMark };
