use vektoris_core::demo::create_demo_workspace;

fn main() {
    let dir = std::env::temp_dir().join("vektoris-demo-diff");
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).expect("create temp dir");
    let demo = create_demo_workspace(&dir).expect("demo workspace");
    println!("{}", demo.diff);
    let _ = std::fs::remove_dir_all(&dir);
}
