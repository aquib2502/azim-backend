/**
 * The old storefront's content, copied from azim-store: src/data/* and the words and choices written
 * into its home page components. The shop's name, phone and WhatsApp number from src/data/store.ts
 * are already the defaults of the settings service. Pictures are in ./images, one per product, named
 * after the product's id here.
 */
import type { Audience, ImageDisplay, Need, Purpose } from "../../src/generated/prisma/enums.js";
import type { SectionContent } from "../../src/modules/cms/schema.js";

export type SeedProduct = {
  id: string;
  name: string;
  slug: string;
  category: string;
  image: string;
  width: number;
  height: number;
  display: ImageDisplay;
  description: string;
  /** Rupees. Only set where the shop's own material states a price. */
  price?: number;
  featured?: boolean;
  tags: string[];
  needs: Need[];
  audiences: Audience[];
  purposes: Purpose[];
};

type SeedCategory = {
  /** Also the slug, so the old store's links keep working. */
  id: string;
  name: string;
  short: string;
  description: string;
  /** The id of the product whose picture the category shows. */
  picture: string | null;
  imageDisplay: ImageDisplay;
};

// src/data/categories.ts, with the way CategoryCard.tsx shows each picture. Thobes is new and empty.
export const categories: SeedCategory[] = [
  {
    id: "books",
    name: "Islamic Books",
    short: "Books",
    description: "Namaz guides, duas, hadith and bayans, many in Roman Urdu.",
    picture: "sunnaten",
    imageDisplay: "cover",
  },
  {
    id: "caps",
    name: "Prayer Caps",
    short: "Prayer Caps",
    description: "Knitted, ribbed and stitched caps for salah and daily wear.",
    picture: "caps-fabric",
    imageDisplay: "photo",
  },
  {
    id: "miswak",
    name: "Miswak & Personal Care",
    short: "Miswak",
    description: "Sealed natural tooth-sticks, a daily sunnah.",
    picture: "miswak",
    imageDisplay: "cover",
  },
  {
    id: "fragrance",
    name: "Attar & Bakhoor",
    short: "Attar & Bakhoor",
    description: "Attar in glass and burners for a fragrant home.",
    picture: "burner",
    imageDisplay: "photo",
  },
  { id: "thobes", name: "Thobes", short: "Thobes", description: "", picture: null, imageDisplay: "cover" },
];

// Footer.tsx
export const footerBlurb = "Islamic books, prayer caps, miswak, attar and bakhoor for everyday life.";

type Ids = {
  product: (id: string) => string;
  category: (id: string) => string;
  /** The media record of a product's picture. */
  picture: (id: string) => string;
};

/** The old home page, top to bottom. */
export function homeSections({ product, category, picture }: Ids): SectionContent[] {
  return [
    {
      // HeroSection.tsx and HeroShowcase.tsx
      type: "hero",
      content: {
        headline: [
          { text: "Islamic books,", style: "strong" },
          { text: "prayer caps,", style: "italic" },
          { text: "miswak and attar", style: "regular" },
        ],
        text: "Urdu books in Roman script, prayer caps in knit and fabric, sealed miswak and Dana attar.",
        primary: { label: "Shop the collection", href: "/products" },
        secondary: { label: "Explore categories", href: "#categories" },
        rotateMs: 3000,
        slides: [
          { productId: product("attar"), fit: "cover", backdrop: null },
          { productId: product("muawin"), fit: "contain", backdrop: "#d9cdb8" },
          { productId: product("caps-fabric"), fit: "cover", backdrop: null },
          { productId: product("sunnaten"), fit: "contain", backdrop: "#cfd8c8" },
          { productId: product("momin"), fit: "contain", backdrop: "#d9cdb8" },
        ],
      },
    },
    {
      // CategorySection.tsx
      type: "category_tiles",
      content: {
        heading: "Shop by category",
        text: "Go straight to what you came for.",
        categoryIds: ["books", "caps", "miswak", "fragrance"].map(category),
      },
    },
    {
      // FeaturedProducts.tsx
      type: "product_row",
      content: {
        heading: "Featured products",
        productIds: ["sunnaten", "caps-knit", "namaaz", "miswak", "chahal", "attar", "muawin", "burner"].map(product),
      },
    },
    {
      // CollectionsSection.tsx: the banner, then the rows under it
      type: "collection_banner",
      content: {
        sectionHeading: "More from the shop",
        heading: "Books",
        text: "Fiqh, hadith, Umrah guidance, books for sisters and primers for young learners.",
        button: { label: "Browse books", href: "/products?category=books" },
        mediaIds: ["deen", "bikhre", "tohfa", "umrah", "miftah"].map(picture),
      },
    },
    {
      type: "promo_rows",
      content: {
        rows: [
          {
            title: "Everyday personal care",
            text: "Sealed miswak sticks to keep at home, in your bag and by the prayer mat.",
            mediaId: picture("miswak"),
            fit: "contain",
            link: { label: "Shop miswak", href: "/products?category=miswak" },
          },
          {
            title: "Namaz guides",
            text: "Namaz guides that walk through the prayer step by step.",
            mediaId: picture("namaaz"),
            fit: "contain",
            link: { label: "Shop namaz guides", href: "/products?q=namaz" },
          },
          {
            title: "Prayer caps",
            text: "Prayer caps in white knit, ribbed colours and soft black.",
            mediaId: picture("caps-knit"),
            fit: "cover",
            link: { label: "Shop caps", href: "/products?category=caps" },
          },
        ],
      },
    },
    {
      // RecommendTeaser.tsx
      type: "recommend_teaser",
      content: {
        heading: "AI product recommendation",
        text: "Not sure where to start? Answer three short questions, starting with what you are looking for.",
      },
    },
    {
      // WhyShop.tsx
      type: "feature_points",
      content: {
        heading: "Finding what you need",
        points: [
          {
            icon: "layout-grid",
            title: "Books, caps, miswak and fragrance",
            text: "Browse each category on its own, or see everything at once.",
          },
          {
            icon: "search",
            title: "Search and filter",
            text: "Look up namaz, dua or topi, sort by name, or narrow by category.",
          },
          {
            icon: "book-open-check",
            title: "Three-question finder",
            text: "Answer three short questions and get matching products, each with a reason.",
          },
        ],
      },
    },
  ];
}

// src/data/products.ts, unchanged. The order matters: the store's default sort follows creation order.
// Names, authors and descriptions are taken from the covers and the shop's own flyers.
export const products: SeedProduct[] = [
  {
    id: "sunnaten",
    name: "Rasoolullah ki Pyari Pyari Sunnaten",
    slug: "rasoolullah-ki-pyari-pyari-sunnaten",
    category: "books",
    image: "/products/sunnaten.webp",
    width: 892,
    height: 1430,
    display: "cover",
    description: "A collection of more than 2,000 sunnahs by Mufti Imtiyaz Ahmad Talib Madani Alamzahiri. Urdu in Roman script.",
    featured: true,
    tags: ["sunnah", "seerat", "dua", "roman urdu"],
    needs: ["books"],
    audiences: ["myself", "family", "someone", "child", "household"],
    purposes: ["learning", "everyday", "gifting"],
  },
  {
    id: "maqsad",
    name: "Maqsad-e-Zindagi",
    slug: "maqsad-e-zindagi",
    category: "books",
    image: "/products/maqsad.webp",
    width: 468,
    height: 787,
    display: "cover",
    description: "Compiled by Hafiz Saeed Ahmad Sahab: sunnahs, manners and daily guidance on the purpose of life. Urdu in Roman script.",
    featured: true,
    tags: ["sunnah", "adab", "roman urdu"],
    needs: ["books", "gifts"],
    audiences: ["myself", "family", "someone", "household"],
    purposes: ["learning", "everyday", "gifting"],
  },
  {
    id: "maqsad-hb",
    name: "Maqsad-e-Zindagi (Illustrated Cover Edition)",
    slug: "maqsad-e-zindagi-illustrated-cover-edition",
    category: "books",
    image: "/products/maqsad-hb.webp",
    width: 908,
    height: 1430,
    display: "cover",
    description: "Hafiz Saeed Ahmad Sahab's compilation in the edition with the Haram on the cover. Urdu in Roman script.",
    tags: ["sunnah", "adab", "hardcover"],
    needs: ["books", "gifts"],
    audiences: ["myself", "family", "someone", "household"],
    purposes: ["learning", "gifting"],
  },
  {
    id: "muawin",
    name: "Jadeed Mu'awin-e-Namaz",
    slug: "jadeed-muawin-e-namaz",
    category: "books",
    image: "/products/muawin.webp",
    width: 634,
    height: 948,
    display: "cover",
    description: "A namaz guide by Qari Naseem Ahmed covering the kalimas, the method of prayer and the surahs. Urdu in Roman script.",
    featured: true,
    tags: ["namaz", "salah", "kalima", "guide"],
    needs: ["books", "prayer"],
    audiences: ["myself", "family", "someone", "child", "household"],
    purposes: ["worship", "learning"],
  },
  {
    id: "namaaz",
    name: "Namaaz-e-Mukammal",
    slug: "namaaz-e-mukammal",
    category: "books",
    image: "/products/namaaz.webp",
    width: 293,
    height: 456,
    display: "cover",
    description: "The complete method of namaz with illustrations. Urdu transliteration in Roman script, 156 pages.",
    price: 90,
    featured: true,
    tags: ["namaz", "salah", "illustrated", "guide"],
    needs: ["books", "prayer"],
    audiences: ["myself", "family", "someone", "child", "household"],
    purposes: ["worship", "learning", "everyday"],
  },
  {
    id: "yaseen",
    name: "Surah Yaseen, Jummah and Mulk",
    slug: "surah-yaseen-jummah-and-mulk",
    category: "books",
    image: "/products/yaseen.webp",
    width: 272,
    height: 462,
    display: "cover",
    description: "Surah Yaseen, Surah Jummah and Surah Mulk with Ayatul Kursi and Ahad-naamah. Arabic with Roman transliteration, 56 pages.",
    price: 50,
    tags: ["quran", "surah", "yasin", "mulk", "jumuah"],
    needs: ["books", "prayer"],
    audiences: ["myself", "family", "someone", "child", "household"],
    purposes: ["worship", "everyday"],
  },
  {
    id: "chahal",
    name: "Chahal Hadees (40 Selected Hadiths)",
    slug: "chahal-hadees-40-selected-hadiths",
    category: "books",
    image: "/products/chahal.webp",
    width: 363,
    height: 602,
    display: "cover",
    description: "Forty hadiths with Arabic text, transliteration and Urdu in Roman script.",
    price: 120,
    featured: true,
    tags: ["hadith", "hadees", "forty", "memorise"],
    needs: ["books", "gifts"],
    audiences: ["myself", "family", "someone", "child", "household"],
    purposes: ["learning", "gifting", "everyday"],
  },
  {
    id: "miftah",
    name: "Miftahul Jannah",
    slug: "miftahul-jannah",
    category: "books",
    image: "/products/miftah.webp",
    width: 760,
    height: 1007,
    display: "cover",
    description: "A primer covering kalimas, namaz, masnoon duas, tajweed, short seerat, forty hadiths and the days of Hajj.",
    tags: ["primer", "children", "kalima", "dua", "tajweed", "madrasa"],
    needs: ["books", "prayer"],
    audiences: ["myself", "family", "someone", "child", "household"],
    purposes: ["learning", "everyday"],
  },
  {
    id: "momin",
    name: "Momin ka Hathyaar",
    slug: "momin-ka-hathyaar",
    category: "books",
    image: "/products/momin.webp",
    width: 584,
    height: 891,
    display: "cover",
    description: "Morning and evening adhkar and duas for protection. Arabic with Urdu in Roman script.",
    featured: true,
    tags: ["dua", "adhkar", "protection", "zikr"],
    needs: ["books", "prayer", "gifts"],
    audiences: ["myself", "family", "someone", "household"],
    purposes: ["worship", "everyday", "gifting"],
  },
  {
    id: "aaseebi",
    name: "Aaseebi Asraat se Hifazat ki Chand Kargar Duain",
    slug: "aaseebi-asraat-se-hifazat-ki-chand-kargar-duain",
    category: "books",
    image: "/products/aaseebi.webp",
    width: 922,
    height: 1430,
    display: "cover",
    description: "Duas for protection, compiled by Matloob Ahmed Qasmi. Urdu in Roman script.",
    tags: ["dua", "protection", "ruqyah"],
    needs: ["books", "prayer"],
    audiences: ["myself", "family", "someone", "household"],
    purposes: ["worship", "everyday"],
  },
  {
    id: "umrah",
    name: "Aap Umra Kaise Karein?",
    slug: "aap-umra-kaise-karein",
    category: "books",
    image: "/products/umrah.webp",
    width: 356,
    height: 442,
    display: "cover",
    description: "A step by step Umrah guide by Matloob Ahmad Qasmi. Urdu in Roman script.",
    tags: ["umrah", "hajj", "travel", "guide"],
    needs: ["books", "gifts"],
    audiences: ["myself", "family", "someone", "household"],
    purposes: ["occasion", "learning", "worship", "gifting"],
  },
  {
    id: "deen",
    name: "Deen ki Baatein",
    slug: "deen-ki-baatein",
    category: "books",
    image: "/products/deen.webp",
    width: 628,
    height: 937,
    display: "cover",
    description: "Rulings and everyday teachings by Hazrat Maulana Ashraf Ali Thanvi. Urdu in Roman script.",
    tags: ["fiqh", "masail", "thanvi", "hardcover"],
    needs: ["books"],
    audiences: ["myself", "family", "someone", "household"],
    purposes: ["learning", "everyday"],
  },
  {
    id: "bikhre",
    name: "Bikhre Moti, Volume 1",
    slug: "bikhre-moti-volume-1",
    category: "books",
    image: "/products/bikhre.webp",
    width: 531,
    height: 773,
    display: "cover",
    description: "Narrations, duas and reflections compiled by Maulana Muhammad Yunus Palanpuri. Urdu in Roman script.",
    tags: ["stories", "reflections", "dua", "hardcover"],
    needs: ["books", "gifts"],
    audiences: ["myself", "family", "someone", "household"],
    purposes: ["learning", "everyday", "gifting"],
  },
  {
    id: "tohfa",
    name: "Tohfatunnisa",
    slug: "tohfatunnisa",
    category: "books",
    image: "/products/tohfa.webp",
    width: 916,
    height: 1430,
    display: "cover",
    description: "A daily-life guide for Muslim women by Mufti Mohammed Shafeeq Ahmed Qasmi.",
    tags: ["women", "sisters", "guide"],
    needs: ["books", "gifts"],
    audiences: ["myself", "family", "someone", "household"],
    purposes: ["learning", "everyday", "gifting", "occasion"],
  },
  {
    id: "mastoorat",
    name: "Mastoorat mein Tableeghi Kaam ke Ahem Usool",
    slug: "mastoorat-mein-tableeghi-kaam-ke-ahem-usool",
    category: "books",
    image: "/products/mastoorat.webp",
    width: 902,
    height: 1430,
    display: "cover",
    description: "Letters and sayings on women's dawah work, compiled by Sarah Shamshad. Urdu in Roman script.",
    tags: ["women", "dawah", "tabligh"],
    needs: ["books"],
    audiences: ["myself", "family", "someone", "household"],
    purposes: ["learning"],
  },
  {
    id: "cheh",
    name: "Cheh Number ki Mehnat",
    slug: "cheh-number-ki-mehnat",
    category: "books",
    image: "/products/cheh.webp",
    width: 925,
    height: 1430,
    display: "cover",
    description: "On the six points, by Hazrat Maulana Sa'ad Sahab Kandhalwi. Roman script.",
    tags: ["dawah", "six points", "tabligh"],
    needs: ["books"],
    audiences: ["myself", "family", "someone", "household"],
    purposes: ["learning"],
  },
  {
    id: "malf-ilyas",
    name: "Malfuzaat: Maulana Ilyas",
    slug: "malfuzaat-maulana-ilyas",
    category: "books",
    image: "/products/malf-ilyas.webp",
    width: 496,
    height: 787,
    display: "cover",
    description: "Sayings of Hazrat Maulana Ilyas, compiled by Maulana Manzoor Naumani.",
    tags: ["malfuzat", "sayings", "tabligh"],
    needs: ["books"],
    audiences: ["myself", "family", "someone", "household"],
    purposes: ["learning"],
  },
  {
    id: "malf-yusuf",
    name: "Malfoozat o Iqtibasat: Maulana Yusuf",
    slug: "malfoozat-o-iqtibasat-maulana-yusuf",
    category: "books",
    image: "/products/malf-yusuf.webp",
    width: 921,
    height: 1430,
    display: "cover",
    description: "Sayings and extracts of Hazrat Maulana Muhammad Yusuf, compiled by Mufti Muhammad Roshan Shah Qasmi.",
    tags: ["malfuzat", "sayings", "tabligh"],
    needs: ["books"],
    audiences: ["myself", "family", "someone", "household"],
    purposes: ["learning"],
  },
  {
    id: "malf-saad",
    name: "Malfoozaat: Ijtimaiyat aur Wahdat-e-Kalima",
    slug: "malfoozaat-ijtimaiyat-aur-wahdat-e-kalima",
    category: "books",
    image: "/products/malf-saad.webp",
    width: 547,
    height: 827,
    display: "cover",
    description: "Sayings of Hazrat Maulana Muhammad Sa'ad Kandhalvi on unity, compiled by Maulana Ahmad Miyan Nadvi.",
    tags: ["malfuzat", "sayings", "unity"],
    needs: ["books"],
    audiences: ["myself", "family", "someone", "household"],
    purposes: ["learning"],
  },
  {
    id: "miswak",
    name: "Miswak",
    slug: "miswak",
    category: "miswak",
    image: "/products/miswak.webp",
    width: 316,
    height: 781,
    display: "cover",
    description: "Natural tooth-stick, individually sealed. Using the miswak is a well-known sunnah.",
    featured: true,
    tags: ["miswak", "siwak", "sunnah", "oral care"],
    needs: ["care", "prayer", "gifts"],
    audiences: ["myself", "family", "someone", "child", "household"],
    purposes: ["everyday", "worship"],
  },
  {
    id: "caps-knit",
    name: "White Knitted Prayer Cap",
    slug: "white-knitted-prayer-cap",
    category: "caps",
    image: "/products/caps-knit.webp",
    width: 1080,
    height: 608,
    display: "cover",
    description: "Soft white knitted cap with a zigzag openwork pattern.",
    featured: true,
    tags: ["topi", "kufi", "cap", "white", "knit"],
    needs: ["clothing", "prayer", "gifts"],
    audiences: ["myself", "family", "someone", "child", "household"],
    purposes: ["everyday", "worship", "gifting", "occasion"],
  },
  {
    id: "caps-fabric",
    name: "Ribbed Fabric Prayer Cap",
    slug: "ribbed-fabric-prayer-cap",
    category: "caps",
    image: "/products/caps-fabric.webp",
    width: 936,
    height: 896,
    display: "cover",
    description: "Structured, stitched cap shown in navy, with a range of other muted shades.",
    featured: true,
    tags: ["topi", "kufi", "cap", "navy", "colours"],
    needs: ["clothing", "prayer", "gifts"],
    audiences: ["myself", "family", "someone", "household"],
    purposes: ["everyday", "occasion", "gifting", "worship"],
  },
  {
    id: "caps-black",
    name: "Black Stitched Prayer Cap",
    slug: "black-stitched-prayer-cap",
    category: "caps",
    image: "/products/caps-black.webp",
    width: 1100,
    height: 809,
    display: "cover",
    description: "Soft black fabric cap with panel stitching.",
    tags: ["topi", "kufi", "cap", "black"],
    needs: ["clothing", "prayer"],
    audiences: ["myself", "family", "someone", "household"],
    purposes: ["everyday", "worship"],
  },
  {
    id: "attar",
    name: "Dana Attar Bottle, 100 g",
    slug: "dana-attar-bottle-100-g",
    category: "fragrance",
    image: "/products/attar.webp",
    width: 864,
    height: 1210,
    display: "photo",
    description: "Glass bottle with a wood and brass-tone stopper, labelled Dana and packed by Azim & Company. Net weight 100 g.",
    featured: true,
    tags: ["attar", "ittar", "perfume", "fragrance"],
    needs: ["care", "gifts"],
    audiences: ["myself", "family", "someone", "household"],
    purposes: ["gifting", "occasion", "everyday"],
  },
  {
    id: "burner",
    name: "Electric Bakhoor Burner",
    slug: "electric-bakhoor-burner",
    category: "fragrance",
    image: "/products/burner.webp",
    width: 900,
    height: 1248,
    display: "photo",
    description: "Corded burner with a black pierced bowl on a gold-tone base, for bakhoor at home.",
    featured: true,
    tags: ["bakhoor", "oud", "incense", "burner", "home"],
    needs: ["gifts", "prayer"],
    audiences: ["family", "household", "myself", "someone"],
    purposes: ["occasion", "gifting", "everyday"],
  },
];
