// Icons for the tools in config/tools.ts (used by the tools page and the header menus)
import type React from 'react';
import { CalendarDays, FileImage, Maximize2, Scissors, Shapes, Sparkles, Wand2 } from 'lucide-react';

export const TOOL_ICONS: Record<string, React.ComponentType<{ className?: string }>> = {
  Sparkles,
  Scissors,
  FileImage,
  Maximize2,
  Shapes,
  Wand2,
  CalendarDays,
};
