interface PdfkitStandardFontData {
  name: string;
}

declare module "pdfkit" {
  export function registerStdFonts(...fontData: PdfkitStandardFontData[]): void;
}

declare module "pdfkit/standard-fonts/Courier" {
  const font: PdfkitStandardFontData;
  export default font;
}
declare module "pdfkit/standard-fonts/CourierBold" {
  const font: PdfkitStandardFontData;
  export default font;
}
declare module "pdfkit/standard-fonts/CourierBoldOblique" {
  const font: PdfkitStandardFontData;
  export default font;
}
declare module "pdfkit/standard-fonts/CourierOblique" {
  const font: PdfkitStandardFontData;
  export default font;
}
declare module "pdfkit/standard-fonts/Helvetica" {
  const font: PdfkitStandardFontData;
  export default font;
}
declare module "pdfkit/standard-fonts/HelveticaBold" {
  const font: PdfkitStandardFontData;
  export default font;
}
declare module "pdfkit/standard-fonts/HelveticaBoldOblique" {
  const font: PdfkitStandardFontData;
  export default font;
}
declare module "pdfkit/standard-fonts/HelveticaOblique" {
  const font: PdfkitStandardFontData;
  export default font;
}
declare module "pdfkit/standard-fonts/Symbol" {
  const font: PdfkitStandardFontData;
  export default font;
}
declare module "pdfkit/standard-fonts/TimesBold" {
  const font: PdfkitStandardFontData;
  export default font;
}
declare module "pdfkit/standard-fonts/TimesBoldItalic" {
  const font: PdfkitStandardFontData;
  export default font;
}
declare module "pdfkit/standard-fonts/TimesItalic" {
  const font: PdfkitStandardFontData;
  export default font;
}
declare module "pdfkit/standard-fonts/TimesRoman" {
  const font: PdfkitStandardFontData;
  export default font;
}
declare module "pdfkit/standard-fonts/ZapfDingbats" {
  const font: PdfkitStandardFontData;
  export default font;
}
