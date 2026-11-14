// components/customer-menu/MenuItemModal.tsx
import { useState, useEffect } from "react";
import { X } from "lucide-react";
import Image from "next/image";
import { MenuItem } from "@/lib/types/menu";
import { getDefaultMenuImage } from "@/lib/utils/image-url";

interface MenuItemModalProps {
  item: MenuItem | null;
  isOpen: boolean;
  onClose: () => void;
}

export default function MenuItemModal({
  item,
  isOpen,
  onClose,
}: MenuItemModalProps) {
  // Scroll lock - prevent background scrolling when modal is open
  useEffect(() => {
    if (isOpen) {
      // Save current scroll position
      const scrollY = window.scrollY;

      // Lock scroll
      document.body.style.position = "fixed";
      document.body.style.top = `-${scrollY}px`;
      document.body.style.width = "100%";

      return () => {
        // Restore scroll
        document.body.style.position = "";
        document.body.style.top = "";
        document.body.style.width = "";
        window.scrollTo(0, scrollY);
      };
    }
  }, [isOpen]);

  // Escape closes it (keyboards, desktop)
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, onClose]);

  if (!item || !isOpen) return null;

  // Keyed by item, so every item starts from clean state. Nothing from the previously opened
  // item (its photo, the tall-photo frame) can show while the new item's photo loads.
  return <ItemSheet key={item.id} item={item} onClose={onClose} />;
}

function ItemSheet({ item, onClose }: { item: MenuItem; onClose: () => void }) {
  const fallbackImage = getDefaultMenuImage();
  // The photo that failed to load, if any; the default image is shown instead
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  // Tall photos get a taller frame so they are not cut down to a thin slice
  const [isPortrait, setIsPortrait] = useState(false);
  // The full-size photo fades in over the small one once it has loaded
  const [fullSizeLoaded, setFullSizeLoaded] = useState(false);

  const imageSrc =
    item.image && item.image !== failedSrc ? item.image : fallbackImage;
  const hasMultipleSizes = item.sizes.length > 1;

  const handlePhotoSize = (image: HTMLImageElement) => {
    setIsPortrait(image.naturalHeight > image.naturalWidth * 1.1);
  };

  const getCurrentPrice = () => {
    const firstSize = item.sizes[0];
    if (firstSize) {
      return item.price[firstSize.toLowerCase()] || Object.values(item.price)[0];
    }
    return Object.values(item.price)[0];
  };

  return (
    // Bottom sheet on phones, centred card from the sm breakpoint up
    <div
      className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label={item.name}
    >
      {/* Backdrop */}
      <div
        className="absolute inset-0 bg-black/60 backdrop-blur-sm animate-in fade-in duration-200"
        onClick={onClose}
      />

      {/* Sheet: sized by its content, never taller than the screen */}
      <div className="relative flex max-h-[92dvh] w-full max-w-md flex-col overflow-hidden rounded-t-[28px] bg-white shadow-2xl animate-in slide-in-from-bottom duration-300 sm:max-h-[88dvh] sm:rounded-3xl sm:slide-in-from-bottom-0 sm:zoom-in-95 sm:duration-200">
        {/* Close button */}
        <button
          onClick={onClose}
          aria-label="Close"
          className="absolute right-3 top-3 z-10 flex h-11 w-11 items-center justify-center rounded-full bg-white/95 text-gray-700 shadow-lg backdrop-blur-sm transition-colors hover:bg-white hover:text-gray-900 active:scale-95"
        >
          <X className="h-5 w-5" />
        </button>

        {/* Food image: shrinks on short screens so the text always has room */}
        <div
          className={`relative w-full shrink-0 overflow-hidden bg-gradient-to-br from-gray-100 to-gray-200 transition-[height] duration-200 ${
            isPortrait
              ? "h-[42dvh] max-h-[26rem] min-h-52 sm:h-[22rem]"
              : "h-[32dvh] max-h-80 min-h-44 sm:h-64"
          }`}
        >
          {/* Small photo: the same file the menu card already loaded (same size hint, so the
              browser has it cached), so something shows at once while the big one loads. */}
          <Image
            src={imageSrc}
            alt=""
            aria-hidden
            fill
            className="object-cover"
            sizes="(max-width: 768px) 50vw, 25vw"
            onLoad={(event) => handlePhotoSize(event.currentTarget)}
            onError={() => setFailedSrc(imageSrc)}
          />

          {/* Full-size photo, fading in over the small one */}
          <Image
            src={imageSrc}
            alt={item.name}
            fill
            priority
            className={`object-cover transition-opacity duration-300 ${
              fullSizeLoaded ? "opacity-100" : "opacity-0"
            }`}
            sizes="(max-width: 768px) 100vw, 448px"
            onLoad={(event) => {
              handlePhotoSize(event.currentTarget);
              setFullSizeLoaded(true);
            }}
            onError={() => setFailedSrc(imageSrc)}
          />

          {/* Grab handle, a hint that this is a sheet (phones only) */}
          <div className="absolute left-1/2 top-2 h-1 w-10 -translate-x-1/2 rounded-full bg-white/70 sm:hidden" />

          {/* Fade so the badge stays readable on bright photos */}
          <div className="absolute inset-x-0 bottom-0 h-1/2 bg-gradient-to-t from-black/35 to-transparent" />

          {/* Veg / non-veg badge - only when a preference is set (not null) */}
          {item.isVeg !== null && (
            <div className="absolute bottom-3 left-4 inline-flex items-center gap-2 rounded-full bg-white/95 py-1 pl-1.5 pr-3 text-xs font-semibold text-gray-800 shadow-md">
              <span
                className={`flex h-4 w-4 items-center justify-center rounded-sm border-2 ${
                  item.isVeg ? "border-green-600" : "border-red-600"
                }`}
              >
                <span
                  className={`h-2 w-2 rounded-full ${
                    item.isVeg ? "bg-green-600" : "bg-red-600"
                  }`}
                />
              </span>
              {item.isVeg ? "Veg" : "Non-veg"}
            </div>
          )}
        </div>

        {/* Details scroll on their own if a description is very long */}
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-5">
          <div className="flex items-start justify-between gap-4">
            <h2 className="text-xl font-bold leading-snug text-gray-900">
              {item.name}
            </h2>
            {!hasMultipleSizes && (
              <span className="shrink-0 rounded-full bg-orange-50 px-3 py-1 text-base font-bold text-orange-600">
                Nu. {getCurrentPrice()}
              </span>
            )}
          </div>

          {item.description && (
            <p className="mt-3 whitespace-pre-line text-[15px] leading-relaxed text-gray-600">
              {item.description}
            </p>
          )}

          {/* Several sizes: a plain price list (customers order with the waiter) */}
          {hasMultipleSizes && (
            <div className="mt-5">
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-500">
                Options
              </h3>
              <ul className="space-y-2">
                {item.sizes.map((size) => {
                  const sizePrice =
                    item.price[size.toLowerCase()] ||
                    item.price[Object.keys(item.price)[0]];
                  return (
                    <li
                      key={size}
                      className="flex items-center justify-between gap-3 rounded-2xl border border-orange-100 bg-orange-50/60 px-4 py-3"
                    >
                      <span className="text-sm font-semibold text-gray-800">
                        {size}
                      </span>
                      <span className="text-sm font-bold text-orange-600">
                        Nu. {sizePrice}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
