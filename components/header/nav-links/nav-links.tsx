import NavLink from "./nav-link";
import { useAuth } from "@/components/AuthProvider";
import { useRouter } from "next/navigation";
import { useState, useEffect } from "react";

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
  const router = useRouter();
  const [isClient, setIsClient] = useState(false);

  useEffect(() => {
    setIsClient(true);
  }, []);

  const handleBusinessOwnersClick = () => {
    if (user && isClient) {
      onLinkClick?.();
      router.push("/owner-dashboard/menu-setup");
    }
  };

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

      {user ? (
        <button
          onClick={handleBusinessOwnersClick}
          className="ml-2 text-base font-medium bg-primary text-white px-4 py-2 rounded-md hover:shadow-md hover:translate-y-[-2px] transition-all duration-200 ease-in-out"
        >
          {loading ? "Loading..." : "Dashboard"}
        </button>
      ) : (
        <NavLink href="/login" onClick={onLinkClick} className="ml-2">
          Business Owners
        </NavLink>
      )}
    </nav>
  );
}
