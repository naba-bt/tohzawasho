import React from "react";

import SelectField from "@/components/ui/SelectField";

interface TimeSelectorProps {
  label: string;
  name: string;
  value: string;
  onChange: (e: React.ChangeEvent<HTMLSelectElement>) => void;
  error?: string;
}

export default function TimeSelector({
  label,
  name,
  value,
  onChange,
  error,
}: TimeSelectorProps) {
  // Generate time options in 30-minute intervals
  const generateTimeOptions = () => {
    const options = [];
    const hours = [
      "12",
      "01",
      "02",
      "03",
      "04",
      "05",
      "06",
      "07",
      "08",
      "09",
      "10",
      "11",
    ];
    const minutes = ["00", "30"];
    const periods = ["AM", "PM"];

    for (const period of periods) {
      for (const hour of hours) {
        for (const minute of minutes) {
          options.push(`${hour}:${minute} ${period}`);
        }
      }
    }

    return options;
  };

  const timeOptions = generateTimeOptions();

  return (
    <SelectField
      label={label}
      name={name}
      value={value}
      onChange={onChange}
      options={timeOptions.map((time) => ({ value: time, label: time }))}
      error={error}
    />
  );
}
