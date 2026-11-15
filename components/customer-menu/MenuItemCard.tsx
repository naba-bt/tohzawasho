// components/customer-menu/MenuItemCard.tsx - FIXED with proper image handling
import { Card } from "@/components/ui/card";
import Image from "next/image";
import { MenuItem } from "@/lib/types/menu";
import { getDefaultMenuImage } from "@/lib/utils/image-url";
import { useEffect, useState } from "react";

interface MenuItemCardProps {
  item: MenuItem;
  onClick: () => void;
  prioritizeLoading?: boolean;
}

export default function MenuItemCard({
  item,
  onClick,
  prioritizeLoading = false,
}: MenuItemCardProps) {
  const fallbackImage = getDefaultMenuImage();
  const [imageError, setImageError] = useState(false);
  const [imageLoading, setImageLoading] = useState(true);
  const [imageSrc, setImageSrc] = useState(item.image || fallbackImage);
  useEffect(() => {
    setImageSrc(item.image || fallbackImage);
    setImageError(false);
    setImageLoading(true);
  }, [item.image, fallbackImage]);

  const isAvailable = item.isAvailable ?? true;

  // Get the lowest price for display
  const prices = Object.values(item.price);
  const minPrice = Math.min(...prices);
  const maxPrice = Math.max(...prices);
  const priceDisplay =
    minPrice === maxPrice
      ? `Nu. ${minPrice}`
      : `Nu. ${minPrice} - Nu. ${maxPrice}`;

  // ✅ FIXED: Better fallback image handling
  const handleImageError = () => {
    if (imageSrc !== fallbackImage) {
      setImageSrc(fallbackImage);
      setImageLoading(true);
      return;
    }

    setImageError(true);
    setImageLoading(false);
  };

  const handleImageLoad = () => {
    setImageLoading(false);
  };

  return (
    <Card
      className={`overflow-hidden transition-transform bg-white shadow-sm ${
        isAvailable
          ? "cursor-pointer hover:scale-[1.02] active:scale-[0.98]"
          : "cursor-default opacity-60"
      }`}
      onClick={isAvailable ? onClick : undefined}
      aria-disabled={!isAvailable}
    >
      <div className="relative">
        {/* Food Image with improved fallback */}
        <div className="relative h-32 bg-gray-200">
          {!imageError ? (
            <Image
              src={imageSrc}
              alt={item.name}
              fill
              className={`object-cover transition-opacity duration-300 ${
                imageLoading ? "opacity-0" : "opacity-100"
              }`}
              sizes="(max-width: 768px) 50vw, 25vw"
              onError={handleImageError}
              onLoad={handleImageLoad}
              priority={prioritizeLoading}
            />
          ) : (
            // ✅ FIXED: SVG fallback that always works
            <div className="w-full h-full flex items-center justify-center bg-gradient-to-br from-gray-100 to-gray-200">
              <svg
                className="w-16 h-16 text-gray-400"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
                xmlns="http://www.w3.org/2000/svg"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={1.5}
                  d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z"
                />
              </svg>
            </div>
          )}

          {/* Loading spinner */}
          {imageLoading && !imageError && (
            <div className="absolute inset-0 flex items-center justify-center bg-gray-200">
              <div className="w-6 h-6 border-2 border-gray-300 border-t-gray-600 rounded-full animate-spin"></div>
            </div>
          )}

          {/* Veg/Non-veg Indicator */}
          <div className="absolute top-2 left-2 z-10">
            {/* Only show vegetarian indicator if preference is specified (not null) */}
            {item.isVeg !== null && (
              <div
                className={`w-4 h-4 rounded-sm border-2 flex items-center justify-center ${
                  item.isVeg
                    ? "border-green-600 bg-white"
                    : "border-red-600 bg-white"
                }`}
              >
                <div
                  className={`w-2 h-2 rounded-full ${
                    item.isVeg ? "bg-green-600" : "bg-red-600"
                  }`}
                />
              </div>
            )}
          </div>

          {/* Sold out overlay: big and plain, so nobody has to guess why a dish can't be opened */}
          {!isAvailable && (
            <div className="absolute inset-0 bg-black/45 flex items-center justify-center z-20">
              <span className="bg-white text-red-700 text-sm font-bold px-3 py-1.5 rounded-full tracking-wide shadow">
                Sold out
              </span>
            </div>
          )}
        </div>

        {/* Item Details */}
        <div className="p-3">
          <h3 className="font-semibold text-sm text-gray-900 mb-1 line-clamp-2">
            {item.name}
          </h3>
          <p className="text-xs text-gray-600 mb-2 line-clamp-2">
            {item.description}
          </p>
          <div className="flex items-center justify-between">
            {item.sizes && item.sizes.length > 1 ? (
              <div className="flex flex-col">
                <span
                  className={`font-bold text-sm ${isAvailable ? "text-primary" : "text-gray-400"}`}
                >
                  From Nu. {minPrice}
                </span>
                <span className="text-xs text-gray-500">
                  {item.sizes.length} options available
                </span>
              </div>
            ) : (
              <span
                className={`font-bold text-sm ${isAvailable ? "text-primary" : "text-gray-400"}`}
              >
                {priceDisplay}
              </span>
            )}
          </div>
        </div>
      </div>
    </Card>
  );
}
