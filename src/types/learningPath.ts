export interface TechnologyResource {
  title: string;
  url: string;
  type: "ARTICLE" | "VIDEO";
}

export interface PathTechnology {
  order: number;
  name: string;
  icon: string;
  resources: TechnologyResource[];
}
