import {
  Briefcase,
  Car,
  CreditCard,
  Film,
  Gift,
  GraduationCap,
  HeartPulse,
  Home,
  Landmark,
  Laptop,
  PiggyBank,
  Plane,
  Repeat,
  ShoppingBag,
  ShoppingCart,
  Tag,
  Utensils,
  Wallet,
  Zap,
  type LucideIcon,
} from 'lucide-react';

export const CATEGORY_ICON_MAP: Record<string, LucideIcon> = {
  briefcase: Briefcase,
  laptop: Laptop,
  home: Home,
  'shopping-cart': ShoppingCart,
  utensils: Utensils,
  car: Car,
  zap: Zap,
  film: Film,
  'shopping-bag': ShoppingBag,
  'heart-pulse': HeartPulse,
  plane: Plane,
  gift: Gift,
  'graduation-cap': GraduationCap,
  repeat: Repeat,
  wallet: Wallet,
  landmark: Landmark,
  'credit-card': CreditCard,
  'piggy-bank': PiggyBank,
  tag: Tag,
};

export const CATEGORY_ICON_OPTIONS = Object.keys(CATEGORY_ICON_MAP);

export const CATEGORY_COLOR_SWATCHES = [
  '#334155',
  '#15803d',
  '#0f766e',
  '#2563eb',
  '#0891b2',
  '#6366f1',
  '#d97706',
  '#ea580c',
  '#dc2626',
  '#db2777',
];

export function CategoryIcon({
  name,
  className = 'h-4 w-4',
}: {
  name?: string | null;
  className?: string;
}) {
  const Icon = (name && CATEGORY_ICON_MAP[name]) || Tag;
  return <Icon className={className} strokeWidth={1.6} />;
}

export function AccountTypeIcon({
  type,
  className = 'h-4 w-4',
}: {
  type: 'cash' | 'bank' | 'card' | 'savings';
  className?: string;
}) {
  const map = {
    cash: Wallet,
    bank: Landmark,
    card: CreditCard,
    savings: PiggyBank,
  };
  const Icon = map[type];
  return <Icon className={className} strokeWidth={1.6} />;
}
