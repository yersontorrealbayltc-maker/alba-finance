export const VE_BANKS: Record<string, string> = {
  '0102':'Banco de Venezuela','0104':'Venezolano de Crédito','0105':'Mercantil','0108':'BBVA Provincial',
  '0114':'Bancaribe','0115':'Banco Exterior','0128':'Banco Caroní','0134':'Banesco','0137':'Sofitasa',
  '0138':'Banco Plaza','0146':'Bangente','0151':'BFC Fondo Común','0156':'100% Banco','0157':'DelSur',
  '0163':'Banco del Tesoro','0166':'Banco Agrícola','0168':'Bancrecer','0169':'R4','0171':'Banco Activo',
  '0172':'Bancamiga','0173':'Internacional de Desarrollo','0174':'Banplus','0175':'Banco Digital de los Trabajadores',
  '0177':'BANFANB','0178':'N58 Banco Digital','0191':'BNC',
};
/** El código son los 4 primeros dígitos de una cuenta de 20. */
export function detectBankCode(account: string): string {
  const d = account.replace(/\D/g, '');
  return d.length === 20 && VE_BANKS[d.slice(0, 4)] ? d.slice(0, 4) : '';
}
