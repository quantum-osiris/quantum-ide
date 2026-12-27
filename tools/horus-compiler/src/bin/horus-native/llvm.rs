//! Minimal LLVM 19 C API boundary. Only Rust-generated IR and the resulting
//! in-memory bitcode enter LLVM. No user-supplied IR, linker, target, or JIT.
use horus_compiler::Artifact;
use std::ffi::{c_char, c_int, c_uint, c_void};
use std::ptr::null_mut;
use std::slice;

type Handle = *mut c_void;
const RETURN_STATUS: c_int = 2; // LLVMReturnStatusAction
const FUNCTION: c_uint = c_uint::MAX; // LLVMAttributeFunctionIndex

unsafe extern "C" {
    fn LLVMContextCreate() -> Handle;
    fn LLVMContextDispose(ctx: Handle);
    fn LLVMCreateMemoryBufferWithMemoryRangeCopy(
        data: *const c_char,
        len: usize,
        name: *const c_char,
    ) -> Handle;
    fn LLVMParseIRInContext(
        ctx: Handle,
        input: Handle,
        module: *mut Handle,
        msg: *mut *mut c_char,
    ) -> c_int;
    fn LLVMVerifyModule(module: Handle, action: c_int, msg: *mut *mut c_char) -> c_int;
    fn LLVMWriteBitcodeToMemoryBuffer(module: Handle) -> Handle;
    fn LLVMParseBitcodeInContext2(ctx: Handle, buffer: Handle, module: *mut Handle) -> c_int;
    fn LLVMGetBufferStart(buf: Handle) -> *const c_char;
    fn LLVMGetBufferSize(buf: Handle) -> usize;
    fn LLVMDisposeMemoryBuffer(buf: Handle);
    fn LLVMDisposeModule(module: Handle);
    fn LLVMGetNamedFunction(module: Handle, name: *const c_char) -> Handle;
    fn LLVMCountBasicBlocks(function: Handle) -> c_uint;
    fn LLVMGetStringAttributeAtIndex(
        function: Handle,
        index: c_uint,
        name: *const c_char,
        len: c_uint,
    ) -> Handle;
    fn LLVMGetStringAttributeValue(attribute: Handle, len: *mut c_uint) -> *const c_char;
    fn LLVMGetModuleFlag(module: Handle, key: *const c_char, len: usize) -> Handle;
    fn LLVMMetadataAsValue(ctx: Handle, md: Handle) -> Handle;
    fn LLVMGetMDNodeNumOperands(value: Handle) -> c_uint;
    fn LLVMGetMDNodeOperands(value: Handle, output: *mut Handle);
    fn LLVMIsAConstantInt(value: Handle) -> Handle;
    fn LLVMConstIntGetZExtValue(value: Handle) -> u64;
}

// Local owners are dropped in reverse construction order, with the context
// outliving every module. The bitcode reader only borrows the memory buffer.
struct Context(Handle);
struct Module(Handle);
struct Buffer(Handle);
impl Drop for Context {
    fn drop(&mut self) {
        unsafe { LLVMContextDispose(self.0) }
    }
}
impl Drop for Module {
    fn drop(&mut self) {
        unsafe { LLVMDisposeModule(self.0) }
    }
}
impl Drop for Buffer {
    fn drop(&mut self) {
        unsafe { LLVMDisposeMemoryBuffer(self.0) }
    }
}

fn check(
    ctx: &Context,
    module: &Module,
    qubits: &str,
    results: &str,
    profile: &str,
    blocks: u32,
) -> Result<(), String> {
    // SAFETY: module is owned and in ctx, LLVM-owned attributes, metadata, and
    // operand pointers are used within the module's lifetime only.
    unsafe {
        if LLVMVerifyModule(module.0, RETURN_STATUS, null_mut()) != 0 {
            return Err("LLVM module verification failed".into());
        }
        let main = LLVMGetNamedFunction(module.0, c"main".as_ptr());
        if main.is_null() || LLVMCountBasicBlocks(main) != blocks {
            return Err("Invalid QIR entry point".into());
        }
        for (key, expected) in [
            ("entry_point", ""),
            ("qir_profiles", profile),
            ("required_num_qubits", qubits),
            ("required_num_results", results),
        ] {
            let attr = LLVMGetStringAttributeAtIndex(
                main,
                FUNCTION,
                key.as_ptr().cast(),
                key.len() as c_uint,
            );
            if attr.is_null() {
                return Err("Missing QIR entry attribute".into());
            }
            let mut len = 0;
            let value = LLVMGetStringAttributeValue(attr, &mut len);
            if len as usize != expected.len()
                || (len != 0
                    && (value.is_null()
                        || slice::from_raw_parts(value.cast::<u8>(), len as usize)
                            != expected.as_bytes()))
            {
                return Err("Inconsistent QIR entry attribute".into());
            }
        }
        for (key, expected) in [
            ("qir_major_version", 2),
            ("qir_minor_version", 0),
            ("dynamic_qubit_management", 0),
            ("dynamic_result_management", 0),
        ] {
            let flag = LLVMGetModuleFlag(module.0, key.as_ptr().cast(), key.len());
            if flag.is_null() {
                return Err("Missing QIR module flag".into());
            }
            let node = LLVMMetadataAsValue(ctx.0, flag);
            if LLVMGetMDNodeNumOperands(node) != 1 {
                return Err("Invalid QIR module flag".into());
            }
            let mut value = null_mut();
            LLVMGetMDNodeOperands(node, &mut value);
            if value.is_null()
                || LLVMIsAConstantInt(value).is_null()
                || LLVMConstIntGetZExtValue(value) != expected
            {
                return Err("Inconsistent QIR module flag".into());
            }
        }
    }
    Ok(())
}

pub(super) fn assemble(artifact: &Artifact) -> Result<Vec<u8>, String> {
    let qubits = artifact.manifest["qubits"].to_string();
    let results = artifact.manifest["results"]
        .as_array()
        .ok_or("Missing result map")?
        .len()
        .to_string();
    let (profile, blocks) = match artifact.manifest["profile"].as_str() {
        Some("QIR 2.0 base_profile") => ("base_profile", 4),
        Some("QIR 2.0 adaptive_profile") => {
            // Each check adds a forward success block. Each guarded gate
            // rejoins at its own continuation. Entry and output are shared.
            let branches = artifact.manifest["branches"]
                .as_u64()
                .ok_or("Missing branches")?;
            let checks = artifact
                .llvm_ir
                .matches("call i1 @__quantum__rt__read_result(")
                .count();
            if branches > checks as u64 || checks > 8192 {
                return Err("Inconsistent adaptive branch count".into());
            }
            ("adaptive_profile", 2 + branches as u32 + checks as u32)
        }
        _ => return Err("Unknown QIR profile".into()),
    };
    let ir = artifact.llvm_ir.as_bytes();
    // SAFETY: ParseIR takes ownership of the input copy even on failure.
    // Out-parameters become owned only after success. The serialized bytes are
    // copied out while their LLVM buffer remains live.
    unsafe {
        let ctx = Context(LLVMContextCreate());
        let input = LLVMCreateMemoryBufferWithMemoryRangeCopy(
            ir.as_ptr().cast(),
            ir.len(),
            c"horus".as_ptr(),
        );
        let mut parsed = null_mut();
        if LLVMParseIRInContext(ctx.0, input, &mut parsed, null_mut()) != 0 {
            return Err("LLVM assembly failed".into());
        }
        let module = Module(parsed);
        check(&ctx, &module, &qubits, &results, profile, blocks)?;
        let buffer = Buffer(LLVMWriteBitcodeToMemoryBuffer(module.0));
        let mut roundtrip = null_mut();
        if LLVMParseBitcodeInContext2(ctx.0, buffer.0, &mut roundtrip) != 0 {
            return Err("LLVM bitcode parse failed".into());
        }
        check(&ctx, &Module(roundtrip), &qubits, &results, profile, blocks)?;
        let bytes = slice::from_raw_parts(
            LLVMGetBufferStart(buffer.0).cast::<u8>(),
            LLVMGetBufferSize(buffer.0),
        );
        if !bytes.starts_with(b"BC\xc0\xde") {
            return Err("Invalid bitcode header".into());
        }
        Ok(bytes.to_vec())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn rejects_broken_assembly_and_mismatched_profile_or_resources() {
        let raw = json!({
            "ok":true,"language":"dna-lang","numQubits":1,
            "gates":[{"op":"x","qubits":[0],"params":[],"column":0,"line":1}],
            "metrics":{"numQubits":1,"measurements":0,"totalOps":1,"resets":0,"hasMidCircuitMeasurement":false},
            "diagnostics":[],"sourceSha256":"0".repeat(64),"qasmSha256":"1".repeat(64)
        });
        let mut module = horus_compiler::lower_json(raw.to_string().as_bytes()).unwrap();
        let ir = module.llvm_ir.clone();
        for (from, to) in [
            ("base_profile", "other_profile"),
            ("entry_point", "bad_entry"),
            ("i1 false", "i1 true"),
            ("ret i64 0", "broken"),
        ] {
            module.llvm_ir = ir.replace(from, to);
            assert!(assemble(&module).is_err(), "{from}");
        }
        module.llvm_ir = ir;
        module.manifest["qubits"] = json!(2);
        assert!(assemble(&module).is_err());
    }
}
