import { useId, useState } from "react";
import dynamic from "next/dynamic";
import { LocateFixedIcon } from "lucide-react";

import { controlClass, errorClass, labelClass } from "@/components/ui/field-styles";

interface LocationInputProps {
  value: string;
  onChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onMapClick?: () => void;
  error?: string;
}

// Dynamically import the map modal with no SSR
// This is necessary because Leaflet requires window access
const LeafletMapModal = dynamic(() => import("../map-modal/LeafletMapModal"), {
  ssr: false,
});

export default function LocationInput({
  value,
  onChange,
  onMapClick,
  error,
}: LocationInputProps) {
  const id = useId();
  const [isMapOpen, setIsMapOpen] = useState(false);

  // Simulate an input change event to update parent state
  const handleLocationSelect = (location: {
    address: string;
    lat: number;
    lng: number;
  }) => {
    // Create a synthetic event to pass to onChange
    const syntheticEvent = {
      target: {
        name: "location",
        value: location.address,
      },
    } as React.ChangeEvent<HTMLInputElement>;

    onChange(syntheticEvent);
  };

  const openMap = () => {
    setIsMapOpen(true);
    // Also call the original onMapClick if provided
    if (onMapClick) {
      onMapClick();
    }
  };

  return (
    <div>
      <label htmlFor={id} className={labelClass}>
        Location
      </label>
      <div className="relative">
        <input
          id={id}
          type="text"
          name="location"
          placeholder="Example: below Changangkha Lhakhang"
          value={value}
          onChange={onChange}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          className={controlClass(error, "pr-14")}
        />
        <button
          type="button"
          onClick={openMap}
          aria-label="Choose the place on a map"
          className="absolute right-0.5 top-1/2 grid size-11 -translate-y-1/2 place-items-center rounded-md text-copper-800 hover:bg-copper-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <LocateFixedIcon aria-hidden className="size-5" />
        </button>
      </div>

      {error && (
        <p id={`${id}-error`} className={errorClass}>
          {error}
        </p>
      )}

      {/* Map Modal */}
      {isMapOpen && (
        <LeafletMapModal
          isOpen={isMapOpen}
          onClose={() => setIsMapOpen(false)}
          onLocationSelect={handleLocationSelect}
          initialAddress={value}
        />
      )}
    </div>
  );
}
