export type ToolTag = 'Generate' | 'Convert & Prepare' | 'Enhance' | 'Plan';

export interface ToolRegistryItem {
  id: string;
  name: string;
  // short name for the header menu
  navLabel?: string;
  description: string;
  href?: string;
  iconName: string;
  tag: ToolTag;
  badge: 'NEW' | 'LIVE' | 'UPCOMING';
  status: 'live' | 'soon';
}

export const TOOLS_REGISTRY: ToolRegistryItem[] = [
  // Live tools (first)
  {
    id: 'generator',
    name: 'Metadata Generator',
    description: 'Generate high-ranking titles, descriptions, and keywords in batch for Adobe Stock, Shutterstock, and Freepik.',
    href: '/generator',
    iconName: 'Sparkles',
    tag: 'Generate',
    badge: 'LIVE',
    status: 'live',
  },
  {
    id: 'background-remover',
    name: 'Background Remover',
    navLabel: 'BG Remover',
    description: 'Remove image backgrounds free, right in your browser.',
    href: '/tools/background-remover',
    iconName: 'Scissors',
    tag: 'Enhance',
    badge: 'NEW',
    status: 'live',
  },

  // Upcoming tools (no link)
  {
    id: 'image-converter',
    name: 'Image Converter',
    navLabel: 'Converter',
    description: 'Convert, resize and compress images in your browser.',
    href: '/tools/image-converter',
    iconName: 'FileImage',
    tag: 'Convert & Prepare',
    badge: 'NEW',
    status: 'live',
  },
  {
    id: 'upscale-studio',
    name: 'Upscale Studio',
    navLabel: 'Upscaler',
    description: 'Make small images 2x, 4x or 8x bigger and sharper with AI, free in your browser.',
    href: '/tools/upscale-studio',
    iconName: 'Maximize2',
    tag: 'Enhance',
    badge: 'NEW',
    status: 'live',
  },
  {
    id: 'svg-vectorizer',
    name: 'Image to SVG Vectorizer',
    navLabel: 'Vectorizer',
    description: 'Turn raster images into clean, scalable vectors.',
    href: '/tools/vectorizer',
    iconName: 'Shapes',
    tag: 'Convert & Prepare',
    badge: 'NEW',
    status: 'live',
  },
  {
    id: 'seasonal-calendar',
    name: 'Seasonal Opportunity Planner',
    navLabel: 'Seasonal Planner',
    description: 'Know what to create for Adobe Stock and when to upload it: events by country, AI ideas and demand scores, updated daily.',
    href: '/tools/seasonal-calendar',
    iconName: 'CalendarDays',
    tag: 'Plan',
    badge: 'NEW',
    status: 'live',
  },
];