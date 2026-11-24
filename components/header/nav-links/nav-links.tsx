import NavLink from "./nav-link";
import { useAuth } from "@/components/AuthProvider";
import Link from "next/link";

interface NavLinksProps {
  orientation?: "horizontal" | "vertical";
  className?: string;
  onLinkClick?: () => void;
}

export default function NavLinks({
  orientation = "horizontal",
  className = "",
  onLinkClick,
}: NavLinksProps) {
  const { user, loading } = useAuth();

  return (
    <nav
      className={`flex ${
        orientation === "horizontal" ? "flex-row items-center" : "flex-col"
      } gap-4 ${className}`}
    >
      <NavLink href="/" onClick={onLinkClick}>
        Home
      </NavLink>

      <NavLink href="/about" onClick={onLinkClick}>
        About
      </NavLink>

      <NavLink href="/restaurants" onClick={onLinkClick}>
        Restaurants
      </NavLink>

      <NavLink href="/contact" onClick={onLinkClick}>
        Contact
      </NavLink>

      {loading && !user ? (
        // Skeleton while auth state is being determined — prevents accidental
        // "Business Owners" click before we know the user is logged in
        <div className="ml-2 h-9 w-28 rounded-md bg-gray-200 animate-pulse" />
      ) : user ? (
        <Link
          href="/owner-dashboard/menu-setup"
          onClick={onLinkClick}
          className="ml-2 text-base font-medium bg-primary-strong text-white px-4 py-2 rounded-md hover:shadow-md hover:translate-y-[-2px] transition-all duration-200 ease-in-out"
        >
          Dashboard
        </Link>
      ) : (
        <NavLink href="/login" onClick={onLinkClick} className="ml-2">
          Business Owners
        </NavLink>
      )}
    </nav>
  );
}
