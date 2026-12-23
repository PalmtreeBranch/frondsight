/**
 * A made-up name and a drawn face for somebody nobody knows, so that a list of strangers can be read and talked about.
 * Both come from the id alone and are stored nowhere. Without consent or a sign-in the id changes every day, and the name with it.
 */
const FIRST = [
  "Amber", "Ashen", "Autumn", "Azure", "Beige", "Bold", "Brave", "Breezy", "Bright", "Bronze", "Calm", "Carmine", "Cedar", "Chestnut", "Clever", "Cobalt",
  "Copper", "Coral", "Cosy", "Crimson", "Curious", "Dapper", "Dawn", "Deft", "Dusky", "Eager", "Early", "Ember", "Emerald", "Fern", "Festive", "Fleet",
  "Floral", "Frosty", "Gentle", "Gilded", "Glad", "Golden", "Hazel", "Hearty", "Honey", "Humble", "Indigo", "Ivory", "Jade", "Jaunty", "Jolly", "Keen",
  "Kind", "Lilac", "Lively", "Loyal", "Lucky", "Lunar", "Maple", "Marble", "Marine", "Mellow", "Merry", "Mint", "Misty", "Mossy", "Neat", "Nimble",
  "Noble", "Oaken", "Ochre", "Olive", "Opal", "Patient", "Pearl", "Plucky", "Polar", "Proud", "Quick", "Quiet", "Rosy", "Ruby", "Rustic", "Saffron",
  "Sage", "Sandy", "Scarlet", "Serene", "Silver", "Snowy", "Solar", "Spry", "Steady", "Sunny", "Swift", "Tawny", "Teal", "Tidy", "Umber", "Velvet",
  "Violet", "Warm", "Willow", "Witty",
];
const SECOND = [
  "alpaca", "antelope", "armadillo", "badger", "beaver", "bison", "bobcat", "buffalo", "camel", "capybara", "caracal", "caribou", "chamois", "cheetah", "chinchilla", "chipmunk",
  "civet", "coati", "cougar", "coyote", "crane", "cricket", "curlew", "deer", "dingo", "dolphin", "dormouse", "dragonfly", "eagle", "egret", "eland", "elk",
  "falcon", "fennec", "ferret", "finch", "firefly", "flamingo", "fox", "gazelle", "gecko", "genet", "gibbon", "giraffe", "goldfinch", "goshawk", "grouse", "hare",
  "harrier", "hedgehog", "heron", "hoopoe", "hummingbird", "ibex", "ibis", "iguana", "impala", "jackdaw", "jaguar", "jay", "jerboa", "kestrel", "kingfisher", "kinkajou",
  "kite", "kiwi", "koala", "koi", "kudu", "lapwing", "lark", "lemur", "leopard", "linnet", "llama", "loon", "lynx", "macaw", "magpie", "manatee",
  "mandarin", "marlin", "marmot", "marten", "meadowlark", "meerkat", "merlin", "moose", "moth", "narwhal", "newt", "nightingale", "numbat", "ocelot", "okapi", "opossum",
  "oriole", "oryx", "osprey", "otter", "owl", "panda", "pangolin", "panther", "partridge", "pelican", "penguin", "petrel", "pheasant", "pika", "pine marten", "platypus",
  "plover", "polecat", "porcupine", "puffin", "puma", "quail", "quokka", "rabbit", "raccoon", "raven", "reindeer", "robin", "sable", "salmon", "sandpiper", "seahorse",
  "seal", "serval", "skylark", "sparrow", "springbok", "squirrel", "starling", "stork", "swallow", "swan", "swift", "tamarin", "tanager", "tapir", "tern", "thrush",
  "tiger", "toucan", "trout", "turtle", "wagtail", "wallaby", "walrus", "warbler", "waxwing", "wolf", "wolverine", "wombat", "woodpecker", "wren", "yak", "zebra",
];

/** Two numbers of 32 bits from a text (cyrb53). It spreads well, and that is all it has to do: it hides nothing. */
function mixed(text: string): [number, number] {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) { const code = text.charCodeAt(i); a = Math.imul(a ^ code, 2654435761); b = Math.imul(b ^ code, 1597334677); }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return [a >>> 0, b >>> 0];
}

export function visitorName(id: string): string { const [a, b] = mixed(id); return `${FIRST[a % FIRST.length]} ${SECOND[b % SECOND.length]}`; }

/** Names that say a colour, by the number of that colour: red, orange, yellow, green, teal, blue, violet, pink. */
const COLOURS = [
  ["Carmine", "Coral", "Crimson", "Ember", "Ruby", "Scarlet"], ["Amber", "Autumn", "Bronze", "Cedar", "Chestnut", "Copper", "Maple", "Saffron", "Tawny", "Umber"],
  ["Beige", "Gilded", "Golden", "Hazel", "Honey", "Ochre", "Olive", "Sandy", "Solar", "Sunny"], ["Emerald", "Fern", "Jade", "Mint", "Mossy", "Sage", "Willow"],
  ["Marine", "Teal"], ["Azure", "Cobalt", "Frosty", "Polar", "Snowy"], ["Indigo", "Lilac", "Violet"], ["Dawn", "Rosy"],
];

/** What `<Face>` draws. Small numbers, so that a page can carry hundreds of them. */
export interface Look { /** One of eight colours. */ hue: number; head: number; ears: number; eyes: number; mouth: number; cheeks: number }
export const LOOKS = { hue: 8, head: 3, ears: 6, eyes: 4, mouth: 5, cheeks: 3 } as const;
export function visitorLook(id: string): Look {
  let [rest] = mixed(`face ${id}`);
  const take = (of: number) => { const value = rest % of; rest = Math.floor(rest / of); return value; };
  // A violet heron is violet.
  const any = take(LOOKS.hue), named = COLOURS.findIndex(names => names.includes(visitorName(id).split(" ")[0]));
  return { hue: named < 0 ? any : named, head: take(LOOKS.head), ears: take(LOOKS.ears), eyes: take(LOOKS.eyes), mouth: take(LOOKS.mouth), cheeks: take(LOOKS.cheeks) };
}

/** Whether somebody keeps their id for longer than a day, because they agreed to it. */
export const isLasting = (id: string) => id.startsWith("p");
