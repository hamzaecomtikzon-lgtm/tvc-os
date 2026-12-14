/* Creator search constants: filter options, sources, examples and status labels. */
import { DiscordMark, KreoMark, TikTokMark } from "./marks.jsx";
import { BRAND } from "../../lib/brand.js";

const NICHES = ["Health & wellness", "Beauty & skincare", "Fashion", "Fitness", "Food & drink", "Home & kitchen", "Tech & gadgets", "Pets", "Baby & kids", "Lifestyle", "Other"];
const COUNTRIES = [["US", "United States"], ["GB", "United Kingdom"], ["CA", "Canada"], ["AU", "Australia"], ["DE", "Germany"], ["FR", "France"], ["IT", "Italy"], ["ES", "Spain"], ["MX", "Mexico"], ["BR", "Brazil"], ["PH", "Philippines"], ["MY", "Malaysia"], ["ID", "Indonesia"], ["TH", "Thailand"], ["VN", "Vietnam"], ["SG", "Singapore"], ["PK", "Pakistan"], ["IN", "India"], ["AE", "United Arab Emirates"], ["SA", "Saudi Arabia"]];
const EMPTY = { levels: [], niches: [], countries: [], minFollowers: "", maxFollowers: "", minGmv: "", maxGmv: "", text: "", sort: "gmv", samples: true };
const STATUS = {
  messaged: ["", "Messaged"], invited: ["", `Introduced by ${BRAND}`], joined: ["good", "Joined your server"], replied: ["good", "Replied"], failed: ["rose", "Not delivered"],
};

/** Where to search, in order: [key, label, mark, what it searches]. */
const SOURCES = [
  ["discord", "Discord", DiscordMark, "People in your Discord server"],
  ["kreo", BRAND, KreoMark, `Creators who joined ${BRAND}`],
  ["tiktok", "TikTok", TikTokMark, "Every creator on TikTok Shop"],
];
const EXAMPLES = {
  discord: ["L2+ members", "Members with 10k+ followers", "Gold creators in my server", "Members over $5k GMV"],
  kreo: ["L1–L2 health creators in the US", "Gold beauty creators with 10k+ followers", "L3+ fitness creators", "Supplement creators over $5k GMV"],
  tiktok: ["Skincare routine creators with 10k+ followers", "Supplement reviews L2+", "Home gym workout creators over $5k GMV", "Unboxing tech gadgets"],
};
const PLACEHOLDER = {
  discord: "Search your server, e.g. “L2+ members with 10k+ followers”",
  kreo: "e.g. L1 or L2 health creators in the US with 10k+ followers",
  tiktok: "Describe their videos, e.g. “woman applying skincare in a bathroom, 10k+ followers”",
};

const PER_LIST = 48;
const HOW = { brand: "Your bot", kreo: `${BRAND} intro`, tiktok: "TikTok DM", euka: "TikTok DM (Euka)" };
const FOUND = { discord: "Discord", tiktok: "TikTok", kreo: BRAND };

export { NICHES, COUNTRIES, EMPTY, STATUS, SOURCES, EXAMPLES, PLACEHOLDER, PER_LIST, HOW, FOUND };
