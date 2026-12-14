const test=require('node:test');
const assert=require('node:assert/strict');
const {
 DocumentExtractionError,extractVehicleDocument,normalizeClaudeResult,normalizeIndianDate,
 normalizeWeight,promptFor,getDocumentConfig,validateUpload
}=require('../services/vehicleDocumentExtractionService');

const pngFile=()=>({
 buffer:Buffer.from([137,80,78,71,13,10,26,10,0]),
 size:9,mimetype:'image/png',originalname:'certificate.png'
});

function claudeResponse(value) {
 return {ok:true,json:async()=>({content:[{type:'text',text:JSON.stringify(value)}]})};
}

test('normalizes Indian document dates, identifiers, weights, and confidence without guessing',()=>{
 assert.equal(normalizeIndianDate('10/11/2027'),'2027-11-10');
 assert.equal(normalizeIndianDate('10-11-2027'),'2027-11-10');
 assert.equal(normalizeIndianDate('10 Nov 2027'),'2027-11-10');
 assert.equal(normalizeIndianDate('2027-02-30'),'');
 assert.equal(normalizeWeight('1,250'),1250);
 assert.equal(normalizeWeight('1250 kg'),'');
 assert.equal(normalizeWeight('1250'),1250);
 const config=getDocumentConfig('registration');
 const result=normalizeClaudeResult({
  document_type_match:true,chassis_number:' ab 12 0i ',engine_number:'en 1s 58',
  unladen_weight_kgs:'1000',laden_gv_weight_kgs:'1500',
  confidence:{chassis_number:0.72,engine_number:0.6,unladen_weight_kgs:0.98,laden_gv_weight_kgs:0.99}
 },config);
 assert.equal(result.fields.chassis_number,'AB120I');
 assert.equal(result.fields.engine_number,'EN1S58');
 assert.equal(result.fields.laden_gv_weight_kgs,1500);
 assert.equal(result.confidence.chassis_number,0.72);
});

test('extracts image details through the backend Claude Messages API and warns on mismatched vehicle identity',async()=>{
 let requestOptions;
 const result=await extractVehicleDocument({
  file:pngFile(),documentType:'insurance',
  vehicleContext:{vehicleNumber:'MH12AB1234'},
  apiKey:'server-only-test-key',model:'test-sonnet',
  fetchImpl:async(url,options)=>{
   assert.equal(url,'https://api.anthropic.com/v1/messages');
   requestOptions=options;
   return claudeResponse({
    document_type_match:true,policy_number:' POL/123-ABC ',valid_from:'10/11/2027',valid_to:'2027-12-10',
    vehicle_registration_number:'MH14CD5678',document_chassis_number:'',document_engine_number:'',
    confidence:{policy_number:0.96,valid_from:0.88,valid_to:0.94,vehicle_registration_number:0.91}
   });
  }
 });
 assert.equal(requestOptions.headers['x-api-key'],'server-only-test-key');
 const requestBody=JSON.parse(requestOptions.body);
 assert.equal(requestBody.model,'test-sonnet');
 assert.equal(requestBody.messages[0].content[0].type,'image');
 assert.equal(result.fields.policy_number,'POL/123-ABC');
 assert.equal(result.fields.valid_from,'2027-11-10');
 assert.equal(result.fields.valid_to,'2027-12-10');
 assert.equal(result.source,'vision');
 assert.equal(result.warnings[0].message,'Number does not match vehicle record. Please check.');
});

test('treats RC chassis and engine values as the master values rather than mismatch warnings',()=>{
 const result=normalizeClaudeResult({
  document_type_match:true,vehicle_registration_number:'MH12AB1234',
  chassis_number:'NEWCHASSIS',engine_number:'NEWENGINE',
  unladen_weight_kgs:'1000',laden_gv_weight_kgs:'1500',
  confidence:{chassis_number:0.99,engine_number:0.99,unladen_weight_kgs:0.99,laden_gv_weight_kgs:0.99}
 },getDocumentConfig('registration'),{
  vehicleNumber:'MH12AB1234',chassisNumber:'OLDCHASSIS',engineNumber:'OLDENGINE'
 });
 assert.deepEqual(result.warnings,[]);
 assert.equal(result.fields.chassis_number,'NEWCHASSIS');
});

test('uses extracted selectable PDF text before asking Claude to read a scanned document',async()=>{
 let textWasDisposed=false;
 let sentContent;
 class SelectablePdfParser {
  constructor(options){assert.ok(Buffer.isBuffer(options.data))}
  async getText(){return {text:'Policy Number POL-1. Policy period 10/11/2027 to 10/11/2028. '.repeat(2)}}
  async destroy(){textWasDisposed=true}
 }
 const file={buffer:Buffer.from('%PDF-1.7\ntext'),size:12,mimetype:'application/pdf'};
 await extractVehicleDocument({
  file,documentType:'insurance',apiKey:'server-key',PDFParser:SelectablePdfParser,
  fetchImpl:async(_url,options)=>{
   sentContent=JSON.parse(options.body).messages[0].content;
   return claudeResponse({
    document_type_match:true,policy_number:'POL-1',valid_from:'2027-11-10',valid_to:'2028-11-10',
    confidence:{policy_number:0.99,valid_from:0.94,valid_to:0.94}
   });
  }
 });
 assert.equal(textWasDisposed,true);
 assert.equal(sentContent[0].type,'text');
 assert.match(sentContent[0].text,/Extracted selectable PDF text/);
});

test('sends scanned PDFs as Claude vision documents and rejects the wrong document type',async()=>{
 class ScannedPdfParser {
  async getText(){return {text:''}}
  async destroy(){}
 }
 let sentContent;
 await assert.rejects(
  extractVehicleDocument({
   file:{buffer:Buffer.from('%PDF-1.7\nscan'),size:13,mimetype:'application/pdf'},
   documentType:'statePermit',apiKey:'server-key',PDFParser:ScannedPdfParser,
   fetchImpl:async(_url,options)=>{
    sentContent=JSON.parse(options.body).messages[0].content;
    return claudeResponse({document_type_match:false});
   }
  }),
  error=>error instanceof DocumentExtractionError&&error.code==='wrong_document_type'
 );
 assert.equal(sentContent[0].type,'document');
 assert.match(promptFor(getDocumentConfig('tax')),/tax paid from/);
});

test('rejects unsupported, invalid, and oversized uploads',()=>{
 assert.throws(()=>validateUpload({buffer:Buffer.from('not pdf'),size:7,mimetype:'application/pdf'}),{
  code:'invalid_file'
 });
 assert.throws(()=>validateUpload({
  buffer:Buffer.from('%PDF-1.7'),size:10*1024*1024+1,mimetype:'application/pdf'
 }),{code:'file_too_large'});
 assert.equal(getDocumentConfig('driverLicense'),null);
});
