import {
  Banknote,
  Building2,
  Clapperboard,
  Compass,
  Film,
  Gamepad2,
  GraduationCap,
  HandHeart,
  Hotel,
  House,
  Landmark,
  View,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

// One icon per industry, shared by the homepage cards and the navigation menu.
export const INDUSTRY_ICONS: Record<string, LucideIcon> = {
  'hospitality-tourism': Hotel,
  education: GraduationCap,
  'real-estate-architecture': House,
  'heritage-culture': Landmark,
  'government-municipalities': Building2,
  filmmaking: Clapperboard,
  'nonprofit-international-development': HandHeart,
  'banking-financial-institutions': Banknote,
};

// One icon per pillar, keyed by PILLARS[].iconName.
export const PILLAR_ICONS: Record<string, LucideIcon> = { View, Film, Compass, Gamepad2 };

export const industryIcon = (id: string): LucideIcon => INDUSTRY_ICONS[id] ?? Building2;
