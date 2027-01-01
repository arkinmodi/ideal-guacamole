import { useState } from "react";
import { categories } from "../shared/model.ts";
import type { Category } from "../shared/model.ts";

/** Defaults new meal categories to the local time when the form opens. */
export function MealCategoryField({ category }: { category?: Category }) {
    const [initialCategory] = useState<Category>(() => {
        if (category !== undefined) return category;
        const hour = new Date().getHours();
        if (hour < 11) return "Breakfast";
        if (hour < 16) return "Lunch";
        return "Dinner";
    });

    return (
        <label>
            Category{" "}
            <select name="category" defaultValue={initialCategory}>
                {categories.map((option) => (
                    <option key={option}>{option}</option>
                ))}
            </select>
        </label>
    );
}
