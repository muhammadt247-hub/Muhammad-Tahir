// What the Orbinexa AI Assistant knows about the site, and the ONLY pages it may send people to.
// Keep this in sync with the real site. Do not add features, prices or policies that do not exist.

export type RouteId =
  | 'home'
  | 'generator'
  | 'tools'
  | 'background_remover'
  | 'image_converter'
  | 'vectorizer'
  | 'upscale_studio'
  | 'seasonal_planner'
  | 'marketplace'
  | 'vendors'
  | 'my_orders'
  | 'vendor_page'
  | 'account'
  | 'signup'
  | 'login'
  | 'terms'
  | 'privacy'
  | 'forgot_password'
  | 'licenses';

// Real routes only (checked against the app folder). The assistant can never link anywhere else.
export const ROUTES: Record<RouteId, { path: string; label: string; needsLogin: boolean }> = {
  home: { path: '/', label: 'Home', needsLogin: false },
  generator: { path: '/generator', label: 'Open CSV Generator', needsLogin: true },
  tools: { path: '/tools', label: 'See all tools', needsLogin: true },
  background_remover: { path: '/tools/background-remover', label: 'Open Background Remover', needsLogin: true },
  image_converter: { path: '/tools/image-converter', label: 'Open Image Converter', needsLogin: true },
  vectorizer: { path: '/tools/vectorizer', label: 'Open Image to SVG', needsLogin: true },
  upscale_studio: { path: '/tools/upscale-studio', label: 'Open Upscale Studio', needsLogin: true },
  seasonal_planner: { path: '/tools/seasonal-calendar', label: 'Open Seasonal Planner', needsLogin: true },
  marketplace: { path: '/marketplace', label: 'Open Marketplace', needsLogin: true },
  vendors: { path: '/marketplace?tab=vendors', label: 'See all vendors', needsLogin: true },
  my_orders: { path: '/marketplace/orders', label: 'My orders', needsLogin: true },
  vendor_page: { path: '/marketplace/vendor', label: 'Become a vendor / My vendor page', needsLogin: true },
  account: { path: '/account', label: 'My account', needsLogin: true },
  signup: { path: '/signup', label: 'Create a free account', needsLogin: false },
  login: { path: '/login', label: 'Log in', needsLogin: false },
  terms: { path: '/terms', label: 'Terms of Service', needsLogin: false },
  privacy: { path: '/privacy', label: 'Privacy Policy', needsLogin: false },
  forgot_password: { path: '/forgot-password', label: 'Reset my password', needsLogin: false },
  licenses: { path: '/licenses', label: 'Open-source licences', needsLogin: false },
};

export const ROUTE_IDS = Object.keys(ROUTES) as RouteId[];

// A marketplace search link (the shop opens with the search filled in and results cheapest first)
export function searchHref(q: string): string {
  return '/marketplace?q=' + encodeURIComponent(q.slice(0, 60));
}

// A link to one package in the shop (opens the package, highlighted, with its details)
export function packageHref(productId: string, listingId: string): string {
  return `/marketplace?product=${encodeURIComponent(productId)}&listing=${encodeURIComponent(listingId)}`;
}

// Facts about OrbinexaCSV, written from the real site (pages, settings, credits, marketplace flow, terms).
// Numbers that admins can change (sign-up credits, invite reward) are NOT written here: the server reads them live.
export const SITE_KNOWLEDGE = `
ABOUT
OrbinexaCSV (orbinexacsv.com, still in BETA) is a web toolkit for stock contributors who sell on Adobe Stock,
Shutterstock and Freepik. Main feature: the AI CSV/metadata generator. It also has free image tools, a seasonal
planner and a marketplace for AI tools and digital subscriptions. The whole site uses the menu at the top:
Generator, Marketplace, BG Remover, Converter, Upscaler, Vectorizer, Seasonal Planner, a grid icon for all tools,
and "Buy me coffee" to support the site. On small screens these are in the menu button. Logged-in people also see
a round green WhatsApp button in the bottom-left corner to join the OrbinexaCSV WhatsApp group. There is a light
and dark mode button in the header.

CSV / METADATA GENERATOR (page: generator, login needed)
- Upload images (JPG, PNG, WebP photos and illustrations, also vectors and video frames). The AI writes a title,
  keywords and (for some sites) a description for each image. You review, edit, then export a CSV ready to upload.
- Choose the stock site first: Adobe Stock, Shutterstock, Freepik or General. Columns and limits follow each site's
  rules: Adobe titles up to 150 characters (Adobe recommends about 70) and up to 50 keywords (the first 10 matter most); Shutterstock uses the
  title as "Description", adds 1-2 categories, 7-50 keywords; Freepik titles of 35-100 characters, 5-50 keywords
  (about 20 relevant ones are enough).
- Settings: title length, keyword count, keyword style (single words, two-word phrases or mixed), title prefix and
  suffix, banned title words, banned keywords, extra keywords, white/transparent background, language.
- Every result gets an SEO score with tips (title length, keyword stuffing, title/keyword match, site rules), a
  compliance check for trademarks, brand names and blocked words, and a technical check of the picture.
- Prompt mode writes a text-to-image prompt from an image instead of metadata.
- Cost: 1 credit per image, 1 credit to retitle, 1 credit per prompt. Failed images are refunded automatically.
- Optional: add your own free Gemini or Groq API key under "API Keys" for faster batches. Never share a key in chat.
- Batches run in parallel; Retry redoes one failed image; Stop keeps finished results.
- Better keywords: describe only what is visible; main subject, action and setting first; no repeated words; no
  brand names; no "AI generated", camera or file types in titles/keywords.
- AI images: Adobe needs the "Created using generative AI tools" box ticked after upload; Freepik needs the AI
  label; Shutterstock does not accept AI-generated images.

BACKGROUND REMOVER (page: background_remover, login needed)
- Removes backgrounds in the browser; pictures are not uploaded. Up to 500 images per session, JPG, PNG or WebP.
- Modes: Auto (free, default: icons/logos on a plain background use the exact Graphics method, photos use the photo
  AI), Smart (AI) (1 credit per image: an AI looks at a small preview and picks the method and settings),
  Graphics (plain background; tolerance slider; option to also remove the background color inside shapes),
  Photo (people, products, animals).
- Photo AI: on computers whose browser supports WebGPU it uses the Pro AI (more accurate, about 2 seconds a
  photo; the first time it downloads a 95 MB model with a progress bar, then it is saved in the browser). Other
  computers use the standard AI. Results say "Photo · Pro AI" when the Pro AI was used. Every photo edge is
  cleaned so no color of the old background is left.
- After: pick a new background (transparent, white, colors, any color or your own picture), Refine with an
  erase/restore brush, choose a shop size (Amazon white 2000x2000, Shopify, eBay, Instagram, square or custom),
  PNG or JPG, download one image in HD or all as ZIP. Free samples (animal, product, logo) to try.
- If the model does not download: check the internet, VPN or ad-block, then try again.

IMAGE CONVERTER (page: image_converter, login needed)
- Convert, resize and compress images in the browser. Opens JPG, PNG, WebP, AVIF, GIF and BMP; saves as JPG, PNG
  or WebP with a quality setting. Edit one image and apply the same edits to all; download one by one or as ZIP.

IMAGE TO SVG VECTORIZER (page: vectorizer, login needed)
- Turns JPG, PNG or WebP into SVG vectors in the browser. Styles: line art (black and white drawings, signatures,
  outlines), logos and icons (flat colors), illustrations (cartoons, soft color areas) and detailed (many colors,
  slower, bigger files). Auto picks the best settings per image.
- Best for logos, icons and flat illustrations with sharp edges and few colors; photos become large messy files.
- Tips: too many shapes -> lower colors or raise "Remove small specks"; rough edges -> raise "Edge smoothing";
  blotchy patches -> raise "Clean shading patches"; shades split -> raise "Merge similar shades"; keep or remove the
  white with "Transparent background". Always check the SVG before selling and only trace images you may use.

UPSCALE STUDIO (page: upscale_studio, login needed)
- Makes images 2x, 4x or 8x bigger and sharper with AI, free, in the browser (not uploaded). Shows if the result
  reaches the 4 MP stock minimum. Download as JPG or PNG, or all as ZIP.
- Pro AI (Real-ESRGAN, trained on real photos) runs on computers whose browser supports WebGPU (recent Chrome/Edge):
  it rebuilds real detail (hair, eyes, fabric, leaves) and keeps the original light and colours exactly. The first
  time it downloads a 34 MB model, then it is saved in the browser. Pictures up to 4 MP use Pro AI; bigger ones and
  older computers use the standard AI. Totally free, no credits. It does not invent new details or change faces.

SEASONAL OPPORTUNITY PLANNER (page: seasonal_planner, login needed)
- Upcoming holidays, shopping days, seasons and events for the USA, UK, Canada, Australia, Germany, France, Italy,
  Spain, Netherlands, Saudi Arabia and UAE, with countdowns, the best upload window, an AI sales-potential estimate
  (Very High / High / Medium / Low), AI ideas per asset type, Adobe Stock categories, oversaturated and underserved
  topics and rules to watch. Updated every day. Each event has its own detail page.
- Coming later (not available yet): Adobe Stock Analytics.

MARKETPLACE (page: marketplace, login needed)
- Buy AI tools and subscriptions (for example ChatGPT, Canva, CapCut) from approved vendors. Prices are in
  Pakistani rupees (Rs). Search a tool: every offer from every vendor is shown, cheapest first.
- Vendors tab (page: vendors): search vendors, sort by lowest or highest price, or by name.
- How buying works: open a package and press Order, enter your name and WhatsApp number (you do not pay yet). Then
  join our WhatsApp group, copy the prepared order message and paste it there (My orders > Show order message opens
  it again). We reply with payment details and you pay only OrbinexaCSV, never the vendor. After we confirm payment
  the vendor delivers to us, we check it, then it reaches you. You then have 6 hours to press Confirm or report a
  problem; problems are reviewed fairly.
- Order steps shown on My orders (page: my_orders): Inquiry received -> Waiting for your payment -> Payment
  confirmed -> Being prepared -> Checked, almost ready -> Delivered, please check -> Completed. Other states:
  Problem reported, Cancelled, Refunded.
- Your name and WhatsApp number are never shown to vendors. Vendors are approved by the OrbinexaCSV team.
- Offers: vendors can run discounts and post "Special offer" updates; live ones show on the home page slider and
  in the marketplace.
- Sell on the marketplace: apply on the vendor page (page: vendor_page); the team approves vendors.

ACCOUNT, CREDITS AND HELP
- Account page (page: account): profile (display name), change password with a strength meter, credits, invite
  link and open-source licences. Forgot your password: use "Reset my password" (page: forgot_password).
- Credits: the credits button in the header shows your balance and history. 1 credit = 1 image. Need more credits?
  Contact support (the credits window has an email button). There is no card payment for credits on the site.
- Invite friends: share your invite link from the account page. When a friend signs up with it, confirms their
  email and uses the tools on at least 2 different days, you get the invite reward. Up to 10 friends.
- Sign up: a confirmation email is sent; it can take up to 5 minutes. Check Spam, Junk and Promotions, then press
  Resend. If it still does not arrive, press the green WhatsApp button on the sign-up or log-in screen and the
  team activates the account by hand.
- Support: email support@orbinexacsv.com, or the WhatsApp group. Rules: Terms of Service (page: terms) and Privacy
  Policy (page: privacy). Open-source credits: page licenses.
`;

// General know-how the assistant may share from its own knowledge (clearly as general advice, not site facts).
export const GENERAL_TOPICS = `stock photography and stock contributing (Adobe Stock, Shutterstock, Freepik and similar sites:
how to start, file requirements, common rejection reasons such as noise, focus, artefacts, trademarks, missing model or
property releases, similar content, how to write titles and keywords, categories, pricing and earnings in general,
selling AI-generated content and its rules), photography and editing basics, AI image prompts, vectors and SVG,
image formats and sizes, using AI tools, and simple computer or browser help (cache, ad-block, VPN, WebGPU).`;
